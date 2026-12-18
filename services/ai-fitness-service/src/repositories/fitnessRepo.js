const { createDbPool, withTransaction } = require('../../../shared/db');
const { config } = require('../../../shared/config');

const pool = createDbPool(config.db.aiDb);

async function listExercises({ muscleGroup, equipment, difficulty, search }) {
  const conds = [];
  const params = [];
  if (muscleGroup && muscleGroup !== 'all') {
    conds.push('muscle_group = ?');
    params.push(muscleGroup);
  }
  if (equipment && equipment !== 'all') {
    conds.push('equipment = ?');
    params.push(equipment);
  }
  if (difficulty && difficulty !== 'all') {
    conds.push('difficulty = ?');
    params.push(difficulty);
  }
  if (search) {
    conds.push('(name LIKE ? OR instructions LIKE ? OR muscle_group LIKE ?)');
    const like = `%${search}%`;
    params.push(like, like, like);
  }
  const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
  const [rows] = await pool.query(`SELECT * FROM exercises ${where} ORDER BY muscle_group, name`, params);
  return rows.map((r) => ({
    ...r,
    goal_tags: typeof r.goal_tags === 'string' ? JSON.parse(r.goal_tags) : r.goal_tags || [],
  }));
}

async function createWorkoutPlan(userId, plan) {
  return withTransaction(pool, async (conn) => {
    await conn.query('UPDATE workout_plans SET is_active = 0 WHERE user_id = ?', [userId]);
    const [res] = await conn.query(
      `INSERT INTO workout_plans (
        user_id, title, fitness_goal, experience_level, equipment_available,
        duration_mins, days_per_week, target_muscles, weekly_progression, generation_mode, is_active
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      [
        userId,
        plan.title,
        plan.fitnessGoal,
        plan.experienceLevel,
        JSON.stringify(plan.equipmentAvailable || []),
        plan.durationMins,
        plan.daysPerWeek,
        JSON.stringify(plan.targetMuscles || []),
        plan.weeklyProgression,
        plan.generationMode || 'algorithmic_engine',
      ]
    );
    const planId = res.insertId;

    for (const day of plan.days) {
      await conn.query(
        `INSERT INTO workout_plan_days (plan_id, day_number, day_name, focus_muscles, exercises_json)
         VALUES (?, ?, ?, ?, ?)`,
        [planId, day.dayNumber, day.dayName, day.focusMuscles, JSON.stringify(day.exercises)]
      );
    }

    return getWorkoutPlanById(userId, planId, conn);
  });
}

async function getWorkoutPlanById(userId, planId, conn = pool) {
  const [plans] = await conn.query(
    'SELECT * FROM workout_plans WHERE id = ? AND user_id = ? LIMIT 1',
    [planId, userId]
  );
  if (!plans[0]) return null;
  const p = plans[0];
  const [days] = await conn.query(
    'SELECT * FROM workout_plan_days WHERE plan_id = ? ORDER BY day_number ASC',
    [planId]
  );
  return {
    ...p,
    equipment_available: typeof p.equipment_available === 'string' ? JSON.parse(p.equipment_available) : p.equipment_available,
    target_muscles: typeof p.target_muscles === 'string' ? JSON.parse(p.target_muscles) : p.target_muscles,
    days: days.map((d) => ({
      ...d,
      exercises: typeof d.exercises_json === 'string' ? JSON.parse(d.exercises_json) : d.exercises_json,
    })),
  };
}

async function listWorkoutPlans(userId) {
  const [plans] = await pool.query(
    'SELECT * FROM workout_plans WHERE user_id = ? ORDER BY created_at DESC LIMIT 20',
    [userId]
  );
  const full = [];
  for (const p of plans) {
    full.push(await getWorkoutPlanById(userId, p.id));
  }
  return full;
}

async function logWorkout(userId, data) {
  const [res] = await pool.query(
    `INSERT INTO workout_logs (user_id, plan_id, workout_title, muscle_group, duration_mins, exercises_completed, calories_burned, perceived_effort, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      userId,
      data.plan_id || null,
      data.workout_title,
      data.muscle_group || null,
      data.duration_mins,
      JSON.stringify(data.exercises_completed || []),
      data.calories_burned || Math.round(data.duration_mins * 6.5),
      data.perceived_effort || 7,
      data.notes || null,
    ]
  );
  const [rows] = await pool.query('SELECT * FROM workout_logs WHERE id = ?', [res.insertId]);
  return rows[0];
}

async function listWorkoutLogs(userId, limit = 30) {
  const [rows] = await pool.query(
    'SELECT * FROM workout_logs WHERE user_id = ? ORDER BY logged_at DESC LIMIT ?',
    [userId, limit]
  );
  return rows;
}

async function createNutritionPlan(userId, data) {
  return withTransaction(pool, async (conn) => {
    const [res] = await conn.query(
      `INSERT INTO nutrition_plans (
        user_id, title, goal, dietary_preference, bmr, tdee, target_calories,
        protein_g, carbs_g, fat_g, disclaimer, generation_mode
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        userId,
        data.title,
        data.goal,
        data.dietaryPreference,
        data.bmr,
        data.tdee,
        data.targetCalories,
        data.proteinG,
        data.carbsG,
        data.fatG,
        data.disclaimer,
        data.generationMode || 'algorithmic_engine',
      ]
    );
    const planId = res.insertId;
    for (const m of data.meals) {
      await conn.query(
        `INSERT INTO meal_records (nutrition_plan_id, meal_slot, meal_name, ingredients_notes, calories, protein_g, carbs_g, fat_g)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [planId, m.meal_slot, m.meal_name, m.ingredients_notes || '', m.calories, m.protein_g, m.carbs_g, m.fat_g]
      );
    }
    return getNutritionPlanById(userId, planId, conn);
  });
}

async function getNutritionPlanById(userId, planId, conn = pool) {
  const [plans] = await conn.query(
    'SELECT * FROM nutrition_plans WHERE id = ? AND user_id = ? LIMIT 1',
    [planId, userId]
  );
  if (!plans[0]) return null;
  const [meals] = await conn.query(
    'SELECT * FROM meal_records WHERE nutrition_plan_id = ? ORDER BY FIELD(meal_slot, "breakfast", "lunch", "snack", "dinner")',
    [planId]
  );
  return { ...plans[0], meals };
}

async function listNutritionPlans(userId) {
  const [plans] = await pool.query(
    'SELECT id FROM nutrition_plans WHERE user_id = ? ORDER BY created_at DESC LIMIT 10',
    [userId]
  );
  const full = [];
  for (const p of plans) {
    full.push(await getNutritionPlanById(userId, p.id));
  }
  return full;
}

async function updateMealRecord(userId, mealId, updates) {
  const [rows] = await pool.query(
    `SELECT mr.* FROM meal_records mr
     JOIN nutrition_plans np ON np.id = mr.nutrition_plan_id
     WHERE mr.id = ? AND np.user_id = ? LIMIT 1`,
    [mealId, userId]
  );
  if (!rows[0]) return null;
  await pool.query(
    `UPDATE meal_records
     SET meal_name = COALESCE(?, meal_name),
         ingredients_notes = COALESCE(?, ingredients_notes),
         calories = COALESCE(?, calories),
         protein_g = COALESCE(?, protein_g),
         carbs_g = COALESCE(?, carbs_g),
         fat_g = COALESCE(?, fat_g)
     WHERE id = ?`,
    [
      updates.meal_name ?? null,
      updates.ingredients_notes ?? null,
      updates.calories ?? null,
      updates.protein_g ?? null,
      updates.carbs_g ?? null,
      updates.fat_g ?? null,
      mealId,
    ]
  );
  const [updated] = await pool.query('SELECT * FROM meal_records WHERE id = ?', [mealId]);
  return updated[0];
}

async function logProgress(userId, data) {
  const [res] = await pool.query(
    `INSERT INTO progress_logs (user_id, weight_kg, body_fat_pct, chest_cm, waist_cm, arms_cm, resting_hr, energy_level, notes)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      userId,
      data.weight_kg ?? null,
      data.body_fat_pct ?? null,
      data.chest_cm ?? null,
      data.waist_cm ?? null,
      data.arms_cm ?? null,
      data.resting_hr ?? null,
      data.energy_level ?? null,
      data.notes ?? null,
    ]
  );
  const [rows] = await pool.query('SELECT * FROM progress_logs WHERE id = ?', [res.insertId]);
  return rows[0];
}

async function listProgressLogs(userId, limit = 30) {
  const [rows] = await pool.query(
    'SELECT * FROM progress_logs WHERE user_id = ? ORDER BY logged_at ASC LIMIT ?',
    [userId, limit]
  );
  return rows.map((r) => ({
    ...r,
    weight_kg: r.weight_kg !== null ? Number(r.weight_kg) : null,
    body_fat_pct: r.body_fat_pct !== null ? Number(r.body_fat_pct) : null,
    chest_cm: r.chest_cm !== null ? Number(r.chest_cm) : null,
    waist_cm: r.waist_cm !== null ? Number(r.waist_cm) : null,
    arms_cm: r.arms_cm !== null ? Number(r.arms_cm) : null,
  }));
}

async function createConversation(userId, title, contextSnapshot = {}) {
  const [res] = await pool.query(
    'INSERT INTO ai_conversations (user_id, title, context_snapshot) VALUES (?, ?, ?)',
    [userId, title, JSON.stringify(contextSnapshot)]
  );
  return res.insertId;
}

async function getConversation(userId, conversationId) {
  const [rows] = await pool.query(
    'SELECT * FROM ai_conversations WHERE id = ? AND user_id = ? LIMIT 1',
    [conversationId, userId]
  );
  return rows[0] || null;
}

async function listConversations(userId) {
  const [rows] = await pool.query(
    'SELECT id, title, created_at, updated_at FROM ai_conversations WHERE user_id = ? ORDER BY updated_at DESC LIMIT 20',
    [userId]
  );
  return rows;
}

async function addMessage(conversationId, role, content, metadata = null) {
  const [res] = await pool.query(
    'INSERT INTO ai_messages (conversation_id, role, content, metadata_json) VALUES (?, ?, ?, ?)',
    [conversationId, role, content, metadata ? JSON.stringify(metadata) : null]
  );
  await pool.query('UPDATE ai_conversations SET updated_at = NOW() WHERE id = ?', [conversationId]);
  return res.insertId;
}

async function getConversationMessages(userId, conversationId) {
  const conv = await getConversation(userId, conversationId);
  if (!conv) return null;
  const [messages] = await pool.query(
    'SELECT id, role, content, metadata_json, created_at FROM ai_messages WHERE conversation_id = ? ORDER BY id ASC LIMIT 50',
    [conversationId]
  );
  return { conversation: conv, messages };
}

async function evaluateAndAwardBadges(userId) {
  const [[{ workoutCount }]] = await pool.query('SELECT COUNT(*) AS workoutCount FROM workout_logs WHERE user_id = ?', [userId]);
  const [[{ progressCount }]] = await pool.query('SELECT COUNT(*) AS progressCount FROM progress_logs WHERE user_id = ?', [userId]);
  const [[{ wpCount }]] = await pool.query('SELECT COUNT(*) AS wpCount FROM workout_plans WHERE user_id = ?', [userId]);
  const [[{ npCount }]] = await pool.query('SELECT COUNT(*) AS npCount FROM nutrition_plans WHERE user_id = ?', [userId]);

  const toAward = [];
  if (workoutCount >= 1) toAward.push('first_workout');
  if (workoutCount >= 5) toAward.push('five_workouts');
  if (workoutCount >= 10) toAward.push('ten_workouts');
  if (progressCount >= 1) toAward.push('progress_tracker');
  if (wpCount >= 1 || npCount >= 1) toAward.push('ai_architect');

  for (const slug of toAward) {
    const [b] = await pool.query('SELECT id FROM badges WHERE slug = ? LIMIT 1', [slug]);
    if (b[0]) {
      await pool.query('INSERT IGNORE INTO user_badges (user_id, badge_id) VALUES (?, ?)', [userId, b[0].id]);
    }
  }
}

async function listUserBadges(userId) {
  await evaluateAndAwardBadges(userId);
  const [rows] = await pool.query(
    `SELECT b.slug, b.name, b.description, b.icon, ub.earned_at
     FROM user_badges ub
     JOIN badges b ON b.id = ub.badge_id
     WHERE ub.user_id = ?
     ORDER BY ub.earned_at DESC`,
    [userId]
  );
  return rows;
}

async function saveWeeklyReport(userId, report) {
  const [res] = await pool.query(
    `INSERT INTO weekly_reports (user_id, week_start, workouts_count, total_minutes, consistency_score, summary_text, recommendations_json, generation_mode)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      userId,
      report.weekStart,
      report.workoutsCount,
      report.totalMinutes,
      report.consistencyScore,
      report.summaryText,
      JSON.stringify(report.recommendations || []),
      report.generationMode,
    ]
  );
  const [rows] = await pool.query('SELECT * FROM weekly_reports WHERE id = ?', [res.insertId]);
  return rows[0];
}

async function listWeeklyReports(userId) {
  const [rows] = await pool.query(
    'SELECT * FROM weekly_reports WHERE user_id = ? ORDER BY created_at DESC LIMIT 8',
    [userId]
  );
  return rows.map((r) => ({
    ...r,
    recommendations: typeof r.recommendations_json === 'string' ? JSON.parse(r.recommendations_json) : r.recommendations_json,
  }));
}

module.exports = {
  pool,
  listExercises,
  createWorkoutPlan,
  getWorkoutPlanById,
  listWorkoutPlans,
  logWorkout,
  listWorkoutLogs,
  createNutritionPlan,
  listNutritionPlans,
  updateMealRecord,
  logProgress,
  listProgressLogs,
  createConversation,
  getConversation,
  listConversations,
  addMessage,
  getConversationMessages,
  evaluateAndAwardBadges,
  listUserBadges,
  saveWeeklyReport,
  listWeeklyReports,
};
