const { z } = require('zod');
const fitnessRepo = require('../repositories/fitnessRepo');
const aiProvider = require('./aiProvider');
const { callService } = require('../../../shared/httpClient');
const { config } = require('../../../shared/config');

const NUTRITION_DISCLAIMER =
  'Wellness Notice: Calorie, macro, and meal suggestions are general fitness estimates based on the Mifflin-St Jeor equation and are not medical advice. Consult a qualified healthcare professional or registered dietitian for medical nutrition therapy.';

async function fetchUserContext(user, requestId) {
  try {
    const resp = await callService(`${config.services.authUrl}/internal/users/${user.id}`, {
      user,
      requestId,
      timeoutMs: 3000,
    });
    return resp.data;
  } catch {
    return { user, profile: null, membership: null };
  }
}

async function fetchLiveProducts(user, requestId) {
  try {
    const resp = await callService(`${config.services.storeUrl}/internal/products`, {
      user,
      requestId,
      timeoutMs: 3000,
    });
    return resp.data || [];
  } catch {
    return [];
  }
}

async function fetchMembershipPlans(user, requestId) {
  try {
    const resp = await callService(`${config.services.authUrl}/internal/plans`, {
      user,
      requestId,
      timeoutMs: 3000,
    });
    return resp.data || [];
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// 1. MIFFLIN-ST JEOR + AI NUTRITION ASSISTANT
// ---------------------------------------------------------------------------
function computeMifflinStJeor({ age, gender, weightKg, heightCm, activityLevel, goal, dietaryPreference }) {
  const base = 10 * weightKg + 6.25 * heightCm - 5 * age;
  const bmr = Math.round(gender === 'female' ? base - 161 : base + 5);
  const tdee = Math.round(bmr * activityLevel);

  const goalAdjustment = {
    fat_loss: -400,
    muscle_gain: 300,
    strength: 200,
    endurance: 150,
    general_fitness: 0,
  }[goal] ?? 0;

  const targetCalories = Math.max(1200, tdee + goalAdjustment);

  let proteinMultiplier = goal === 'muscle_gain' || goal === 'strength' ? 2.0 : 1.7;
  if (dietaryPreference === 'high_protein') proteinMultiplier = 2.2;
  const proteinG = Math.round(weightKg * proteinMultiplier);

  const fatShare = dietaryPreference === 'keto' ? 0.65 : 0.25;
  const fatG = Math.round((targetCalories * fatShare) / 9);
  const remainingCals = Math.max(200, targetCalories - (proteinG * 4 + fatG * 9));
  const carbsG = Math.round(remainingCals / 4);

  return { bmr, tdee, targetCalories, proteinG, carbsG, fatG };
}

function buildDeterministicMeals({ targetCalories, proteinG, carbsG, fatG, dietaryPreference }) {
  const splits = [
    { slot: 'breakfast', ratio: 0.25 },
    { slot: 'lunch', ratio: 0.35 },
    { slot: 'snack', ratio: 0.15 },
    { slot: 'dinner', ratio: 0.25 },
  ];

  const catalogs = {
    vegan: {
      breakfast: ['Tofu Scramble & Oats Bowl', 'Rolled oats, chia seeds, soy milk, spiced tofu scramble'],
      lunch: ['Quinoa & Chickpea Power Bowl', 'Roasted chickpeas, quinoa, spinach, tahini lemon dressing'],
      snack: ['Plant Protein Shake & Almonds', '1 scoop plant isolate, banana, 15g roasted almonds'],
      dinner: ['Lentil Dal & Brown Rice', 'Red lentils, steamed broccoli, brown rice, olive oil'],
    },
    vegetarian: {
      breakfast: ['Greek Yogurt Parfait & Oats', 'High-protein Greek yogurt, oats, berries, pumpkin seeds'],
      lunch: ['Paneer & Quinoa Tikka Bowl', 'Grilled low-fat paneer, quinoa, bell peppers, mint chutney'],
      snack: ['Whey Shake & Roasted Makhana', '1 scoop protein, apple slices, roasted foxnuts'],
      dinner: ['Moong Dal & Soya Chunks Stir-Fry', 'Soya chunks, green moong, whole-wheat roti, salad'],
    },
    keto: {
      breakfast: ['3-Egg Avocado Omelette', 'Whole eggs, cheddar, avocado, sautéed spinach in olive oil'],
      lunch: ['Grilled Chicken Caesar Salad', 'Chicken breast, romaine, parmesan, olive oil dressing'],
      snack: ['Walnuts & Whey Isolate', 'Handful of walnuts with water-mixed whey isolate'],
      dinner: ['Pan-Seared Salmon & Zucchini', 'Salmon fillet, buttered zucchini noodles, garlic herbs'],
    },
    balanced: {
      breakfast: ['Egg Whites, Oats & Banana', '4 egg whites + 1 whole egg, rolled oats, sliced banana'],
      lunch: ['Grilled Chicken & Brown Rice Bowl', 'Lean chicken breast (or paneer), brown rice, steamed greens'],
      snack: ['Protein Shake & Mixed Nuts', '1 scoop whey/plant protein, 20g almonds & berries'],
      dinner: ['Lean Fish/Tofu & Sweet Potato', 'Baked fish or firm tofu, sweet potato mash, sautéed veggies'],
    },
  };

  const bank = catalogs[dietaryPreference] || catalogs.balanced;
  return splits.map(({ slot, ratio }) => ({
    meal_slot: slot,
    meal_name: bank[slot][0],
    ingredients_notes: bank[slot][1],
    calories: Math.round(targetCalories * ratio),
    protein_g: Math.round(proteinG * ratio),
    carbs_g: Math.round(carbsG * ratio),
    fat_g: Math.round(fatG * ratio),
  }));
}

const aiMealsSchema = z.object({
  title: z.string().min(3).max(160),
  meals: z.array(z.object({
    meal_slot: z.enum(['breakfast', 'lunch', 'snack', 'dinner']),
    meal_name: z.string().min(2).max(180),
    ingredients_notes: z.string().max(400),
    calories: z.number().int().min(50).max(2500),
    protein_g: z.number().int().min(0).max(200),
    carbs_g: z.number().int().min(0).max(350),
    fat_g: z.number().int().min(0).max(150),
  })).length(4),
});

async function generateNutritionPlan(user, input) {
  const macros = computeMifflinStJeor({
    age: input.age,
    gender: input.gender,
    weightKg: input.weightKg,
    heightCm: input.heightCm,
    activityLevel: input.activityLevel,
    goal: input.goal,
    dietaryPreference: input.dietaryPreference,
  });

  const aiResult = await aiProvider.generateStructured({
    systemPrompt: 'You are a sports nutrition planner. Return strictly valid JSON with "title" and 4 "meals" (breakfast, lunch, snack, dinner) matching the exact calorie and macro targets and dietary preference.',
    userPrompt: JSON.stringify({ ...macros, goal: input.goal, dietaryPreference: input.dietaryPreference }),
    schema: aiMealsSchema,
    fallbackFn: () => ({
      title: `${input.goal.replace('_', ' ').toUpperCase()} (${input.dietaryPreference}) — ${macros.targetCalories} kcal`,
      meals: buildDeterministicMeals({ ...macros, dietaryPreference: input.dietaryPreference }),
    }),
  });

  const saved = await fitnessRepo.createNutritionPlan(user.id, {
    title: aiResult.data.title,
    goal: input.goal,
    dietaryPreference: input.dietaryPreference,
    ...macros,
    disclaimer: NUTRITION_DISCLAIMER,
    generationMode: aiResult.generationMode,
    meals: aiResult.data.meals,
  });

  await fitnessRepo.evaluateAndAwardBadges(user.id);
  return {
    plan: saved,
    generationMode: aiResult.generationMode,
    provider: aiResult.provider,
    fallbackReason: aiResult.fallbackReason,
  };
}

// ---------------------------------------------------------------------------
// 2. AI WORKOUT GENERATOR
// ---------------------------------------------------------------------------
function buildDeterministicWorkoutPlan(exercisesDb, input) {
  const equipSet = new Set(
    (input.availableEquipment && input.availableEquipment.length ? input.availableEquipment : ['bodyweight'])
      .map((e) => e.toLowerCase())
  );
  equipSet.add('bodyweight');

  const pool = exercisesDb.filter((e) => equipSet.has(e.equipment));
  const usable = pool.length >= 4 ? pool : exercisesDb;

  const dayNames = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const splitTemplates = {
    1: [['Full Body Foundation', ['chest', 'back', 'legs', 'core']]],
    2: [['Upper Body Power', ['chest', 'back', 'shoulders', 'biceps']], ['Lower Body & Core', ['legs', 'core', 'triceps']]],
    3: [['Push (Chest/Shoulders/Triceps)', ['chest', 'shoulders', 'triceps']], ['Pull (Back/Biceps)', ['back', 'biceps', 'core']], ['Legs & Conditioning', ['legs', 'core']]],
    4: [['Upper Push Focus', ['chest', 'shoulders', 'triceps']], ['Lower Strength', ['legs', 'core']], ['Upper Pull Focus', ['back', 'biceps']], ['Full Body & Conditioning', ['chest', 'back', 'legs']]],
    5: [['Chest & Triceps', ['chest', 'triceps']], ['Back & Biceps', ['back', 'biceps']], ['Legs', ['legs']], ['Shoulders & Core', ['shoulders', 'core']], ['Full Body', ['chest', 'back', 'legs']]],
  };

  const template = splitTemplates[Math.min(5, Math.max(1, input.daysPerWeek))] || splitTemplates[3];
  const maxExercisesPerDay = input.durationMins >= 75 ? 5 : input.durationMins >= 45 ? 4 : 3;

  const targetFocus = input.targetMuscles && input.targetMuscles.length ? input.targetMuscles : null;
  const days = [];

  for (let i = 0; i < input.daysPerWeek; i++) {
    const [focusTitle, muscles] = template[i % template.length];
    const searchMuscles = targetFocus && i === 0 ? [...new Set([...targetFocus, ...muscles])] : muscles;

    const chosen = [];
    for (const m of searchMuscles) {
      const candidates = usable.filter((ex) => ex.muscle_group === m && !chosen.some((c) => c.name === ex.name));
      for (const c of candidates) {
        if (chosen.length < maxExercisesPerDay) {
          chosen.push({
            name: c.name,
            muscle_group: c.muscle_group,
            equipment: c.equipment,
            sets: input.experienceLevel === 'beginner' ? 3 : 4,
            reps: input.fitnessGoal === 'strength' ? '5-8' : input.fitnessGoal === 'endurance' ? '12-15' : c.default_reps,
            rest_sec: input.fitnessGoal === 'strength' ? 105 : c.default_rest_sec,
            instructions: c.instructions,
            video_url: c.video_url,
          });
        }
      }
    }

    days.push({
      dayNumber: i + 1,
      dayName: dayNames[i % 7],
      focusMuscles: focusTitle,
      exercises: chosen,
    });
  }

  return {
    title: `${input.fitnessGoal.replace('_', ' ').toUpperCase()} — ${input.daysPerWeek}-Day ${input.experienceLevel} Plan`,
    weeklyProgression:
      'Week 1-2: Master form at RPE 7. Week 3: Add 1 rep per set or +2.5kg on compound lifts. Week 4: Deload volume by 25% if recovery dips.',
    days,
  };
}

const aiWorkoutSchema = z.object({
  title: z.string().min(3).max(180),
  weeklyProgression: z.string().min(10).max(1000),
  days: z.array(z.object({
    dayNumber: z.number().int().min(1).max(7),
    dayName: z.string().min(2).max(64),
    focusMuscles: z.string().min(2).max(120),
    exercises: z.array(z.object({
      name: z.string(),
      muscle_group: z.string(),
      equipment: z.string(),
      sets: z.number().int().min(1).max(8),
      reps: z.string(),
      rest_sec: z.number().int().min(15).max(300),
      instructions: z.string(),
      video_url: z.string().nullable().optional(),
    })).min(1),
  })).min(1),
});

async function generateWorkoutPlan(user, input) {
  const exercisesDb = await fitnessRepo.listExercises({});

  const aiResult = await aiProvider.generateStructured({
    systemPrompt: 'You are an NSCA-certified strength coach. Using ONLY the provided exercise catalog, design a structured JSON workout plan with "title", "weeklyProgression", and "days".',
    userPrompt: JSON.stringify({
      request: input,
      availableExercises: exercisesDb.map((e) => ({
        name: e.name,
        muscle_group: e.muscle_group,
        equipment: e.equipment,
        difficulty: e.difficulty,
        instructions: e.instructions,
        video_url: e.video_url,
      })),
    }),
    schema: aiWorkoutSchema,
    fallbackFn: () => buildDeterministicWorkoutPlan(exercisesDb, input),
  });

  const saved = await fitnessRepo.createWorkoutPlan(user.id, {
    ...input,
    equipmentAvailable: input.availableEquipment,
    title: aiResult.data.title,
    weeklyProgression: aiResult.data.weeklyProgression,
    days: aiResult.data.days,
    generationMode: aiResult.generationMode,
  });

  await fitnessRepo.evaluateAndAwardBadges(user.id);
  return {
    plan: saved,
    generationMode: aiResult.generationMode,
    provider: aiResult.provider,
    fallbackReason: aiResult.fallbackReason,
  };
}

// ---------------------------------------------------------------------------
// 3. AI PERSONAL FITNESS COACH (PERSISTENT MULTI-TURN CHAT)
// ---------------------------------------------------------------------------
async function chatWithCoach(user, { conversationId, message }, requestId) {
  const [userCtx, workoutLogs, progressLogs, workoutPlans, products] = await Promise.all([
    fetchUserContext(user, requestId),
    fitnessRepo.listWorkoutLogs(user.id, 5),
    fitnessRepo.listProgressLogs(user.id, 5),
    fitnessRepo.listWorkoutPlans(user.id),
    fetchLiveProducts(user, requestId),
  ]);

  let convId = conversationId;
  if (!convId || !(await fitnessRepo.getConversation(user.id, convId))) {
    convId = await fitnessRepo.createConversation(
      user.id,
      message.slice(0, 60),
      { goal: userCtx.profile?.fitness_goal || 'general_fitness' }
    );
  }

  await fitnessRepo.addMessage(convId, 'user', message);
  const { messages } = await fitnessRepo.getConversationMessages(user.id, convId);

  const inStockProducts = products.filter((p) => p.quantity > 0).slice(0, 6);
  const systemPrompt = `You are EliteFitness AI Coach. Personalize advice using the user's real profile and logs.
User Profile: ${JSON.stringify(userCtx.profile || {})}
Active Membership: ${userCtx.membership?.plan_name || 'Free/None'}
Active Workout Plan: ${workoutPlans[0]?.title || 'None saved yet'}
Recent Workouts: ${JSON.stringify(workoutLogs.slice(0, 3))}
Recent Progress: ${JSON.stringify(progressLogs.slice(-2))}
In-Stock Store Items (only recommend real items from here if asked): ${JSON.stringify(inStockProducts.map((p) => ({ name: p.name, price: p.price, category: p.category })))}
Keep answers practical, concise, encouraging, and include safety cues where relevant. Never diagnose medical conditions.`;

  const aiResult = await aiProvider.generateChat({
    systemPrompt,
    historyMessages: messages.slice(-10),
    fallbackFn: async () => {
      const q = message.toLowerCase();
      const goal = (userCtx.profile?.fitness_goal || 'general_fitness').replace('_', ' ');
      const level = userCtx.profile?.experience_level || 'beginner';
      const activePlan = workoutPlans[0];
      const parts = [];

      if (q.includes('diet') || q.includes('calorie') || q.includes('protein') || q.includes('meal') || q.includes('eat')) {
        const w = Number(userCtx.profile?.weight_kg || 70);
        const h = Number(userCtx.profile?.height_cm || 172);
        const age = Number(userCtx.profile?.age || 25);
        const macros = computeMifflinStJeor({
          age,
          gender: userCtx.profile?.gender || 'male',
          weightKg: w,
          heightCm: h,
          activityLevel: Number(userCtx.profile?.activity_level || 1.55),
          goal: userCtx.profile?.fitness_goal || 'general_fitness',
          dietaryPreference: userCtx.profile?.dietary_preference || 'balanced',
        });
        parts.push(
          `Based on your profile (${w}kg, goal: ${goal}), your estimated Mifflin-St Jeor target is **${macros.targetCalories} kcal/day** (~${macros.proteinG}g protein, ${macros.carbsG}g carbs, ${macros.fatG}g fat).`
        );
        parts.push('You can generate and customize a full 4-meal plan in the **AI Nutrition** tab.');
      } else if (q.includes('workout') || q.includes('split') || q.includes('chest') || q.includes('back') || q.includes('leg') || q.includes('plan')) {
        const exercises = await fitnessRepo.listExercises({});
        const matchedMuscle = ['chest', 'back', 'legs', 'shoulders', 'biceps', 'triceps', 'core'].find((m) => q.includes(m));
        const filtered = matchedMuscle ? exercises.filter((e) => e.muscle_group === matchedMuscle) : exercises.slice(0, 4);
        parts.push(`For your **${goal}** goal (${level} level), here are high-value movements${matchedMuscle ? ` for **${matchedMuscle}**` : ''}:`);
        filtered.slice(0, 4).forEach((e) => {
          parts.push(`• **${e.name}** (${e.equipment}): ${e.default_sets} sets × ${e.default_reps} reps — ${e.instructions}`);
        });
        if (activePlan) {
          parts.push(`Your current saved plan is "${activePlan.title}". Log completed sessions in the Workouts tab so I can track your progression.`);
        }
      } else if (q.includes('supplement') || q.includes('product') || q.includes('buy') || q.includes('equipment')) {
        parts.push('Here are live in-stock items from our Elite Store aligned with your training:');
        inStockProducts.slice(0, 3).forEach((p) => {
          parts.push(`• **${p.name}** (₹${p.price}, ${p.quantity} in stock) — ${p.description}`);
        });
      } else {
        parts.push(`Hi ${user.username}! Looking at your profile (**${goal}**, ${level}) and ${workoutLogs.length} recent logged workouts:`);
        parts.push('1. Aim for 3–5 structured sessions/week with progressive overload (+1 rep or +2.5kg when all target reps feel solid).');
        parts.push('2. Prioritize 7–8 hours of sleep and consistent protein intake across 3–4 meals.');
        parts.push('Ask me about a specific muscle group, calorie/macro targets, or home-gym gear recommendations!');
      }

      return parts.join('\n\n');
    },
  });

  await fitnessRepo.addMessage(convId, 'assistant', aiResult.reply, {
    generationMode: aiResult.generationMode,
    provider: aiResult.provider,
  });

  return {
    conversationId: convId,
    reply: aiResult.reply,
    generationMode: aiResult.generationMode,
    provider: aiResult.provider,
    fallbackReason: aiResult.fallbackReason,
  };
}

// ---------------------------------------------------------------------------
// 4. AI E-COMMERCE RECOMMENDATIONS (GROUNDED IN LIVE STORE DB)
// ---------------------------------------------------------------------------
async function recommendProducts(user, { query = '', currentProductId = null }, requestId) {
  const [userCtx, allProducts] = await Promise.all([
    user?.id ? fetchUserContext(user, requestId) : Promise.resolve({ profile: null }),
    fetchLiveProducts(user, requestId),
  ]);

  const goal = userCtx.profile?.fitness_goal || 'general_fitness';
  const dietary = userCtx.profile?.dietary_preference || 'balanced';
  const inStock = allProducts.filter((p) => p.quantity > 0 && p.id !== Number(currentProductId));

  const scored = inStock.map((p) => {
    let score = 10;
    const reasons = [];
    const goals = Array.isArray(p.target_goals) ? p.target_goals : [];
    const tags = (p.tags || '').toLowerCase();
    const q = query.toLowerCase();

    if (goals.includes(goal)) {
      score += 30;
      reasons.push(`Directly supports your ${goal.replace('_', ' ')} goal`);
    }
    if (dietary === 'vegan' && tags.includes('vegan')) {
      score += 25;
      reasons.push('Matches your vegan dietary preference');
    }
    if (q) {
      const words = q.split(/\s+/).filter((w) => w.length > 2);
      const hay = `${p.name} ${p.description} ${p.category} ${tags}`.toLowerCase();
      const hits = words.filter((w) => hay.includes(w));
      if (hits.length > 0) {
        score += hits.length * 15;
        reasons.push(`Matches "${hits.join(', ')}"`);
      }
    }
    if (p.category === 'Equipment' && (q.includes('home') || (userCtx.profile?.available_equipment || []).includes('dumbbell'))) {
      score += 15;
      reasons.push('Ideal for home workout setups');
    }
    if (reasons.length === 0) {
      reasons.push(`Popular in-stock ${p.category.toLowerCase()} choice (${p.quantity} left)`);
    }

    return {
      ...p,
      recommendationScore: score,
      recommendationReason: reasons.join(' • '),
    };
  });

  scored.sort((a, b) => b.recommendationScore - a.recommendationScore);
  return {
    goalContext: goal,
    recommendations: scored.slice(0, 4),
    outOfStockNote: allProducts.filter((p) => p.quantity <= 0).map((p) => p.name),
  };
}

// ---------------------------------------------------------------------------
// 5. AI PROGRESS ANALYST & WEEKLY REPORT
// ---------------------------------------------------------------------------
async function analyzeProgress(user, requestId) {
  const [workoutLogs, progressLogs, badges, userCtx] = await Promise.all([
    fitnessRepo.listWorkoutLogs(user.id, 60),
    fitnessRepo.listProgressLogs(user.id, 60),
    fitnessRepo.listUserBadges(user.id),
    fetchUserContext(user, requestId),
  ]);

  const now = Date.now();
  const last7 = workoutLogs.filter((w) => now - new Date(w.logged_at).getTime() <= 7 * 86400000);
  const last30 = workoutLogs.filter((w) => now - new Date(w.logged_at).getTime() <= 30 * 86400000);
  const targetDays = userCtx.profile?.preferred_days_per_week || 4;
  const consistencyScore = Math.min(100, Math.round((last7.length / Math.max(1, targetDays)) * 100));

  const totalMinutes30d = last30.reduce((sum, w) => sum + Number(w.duration_mins || 0), 0);
  const totalCalories30d = last30.reduce((sum, w) => sum + Number(w.calories_burned || 0), 0);

  const weights = progressLogs.filter((p) => p.weight_kg !== null);
  const weightDelta =
    weights.length >= 2 ? Number((weights[weights.length - 1].weight_kg - weights[0].weight_kg).toFixed(2)) : null;

  const muscleBreakdown = {};
  for (const w of last30) {
    const m = w.muscle_group || 'full_body';
    muscleBreakdown[m] = (muscleBreakdown[m] || 0) + 1;
  }

  const adjustments = [];
  if (last7.length === 0) {
    adjustments.push('No workouts logged in the past 7 days—schedule a 30-minute starter session today to rebuild momentum.');
  } else if (consistencyScore >= 90) {
    adjustments.push('Strong adherence! Consider increasing compound working weights by 2.5–5% next week.');
  } else {
    adjustments.push(`You completed ${last7.length} of ${targetDays} target sessions this week. Try shorter 35-minute sessions on busy days to protect consistency.`);
  }

  if (weightDelta !== null) {
    const goal = userCtx.profile?.fitness_goal || 'general_fitness';
    if (goal === 'fat_loss' && weightDelta > 0.5) {
      adjustments.push(`Weight increased by +${weightDelta}kg across logged check-ins; review daily calorie intake or add 2 low-impact cardio finishers.`);
    } else if (goal === 'muscle_gain' && weightDelta < -0.5) {
      adjustments.push(`Weight dropped by ${weightDelta}kg; consider adding +200 kcal/day with post-workout carbs & protein.`);
    } else {
      adjustments.push(`Weight trend (${weightDelta >= 0 ? '+' : ''}${weightDelta}kg) aligns cleanly with your current plan.`);
    }
  } else {
    adjustments.push('Log at least 2 body-weight check-ins so the analyst can compute your body-composition trend.');
  }

  return {
    metrics: {
      workoutsLast7Days: last7.length,
      workoutsLast30Days: last30.length,
      targetDaysPerWeek: targetDays,
      consistencyScore,
      totalMinutes30d,
      totalCalories30d,
      weightDeltaKg: weightDelta,
      muscleBreakdown,
    },
    charts: {
      weightSeries: weights.map((w) => ({
        date: new Date(w.logged_at).toLocaleDateString('en-IN', { month: 'short', day: 'numeric' }),
        weightKg: w.weight_kg,
        waistCm: w.waist_cm,
      })),
      workoutFrequency: last30
        .slice()
        .reverse()
        .map((w) => ({
          date: new Date(w.logged_at).toLocaleDateString('en-IN', { month: 'short', day: 'numeric' }),
          minutes: w.duration_mins,
          effort: w.perceived_effort,
        })),
    },
    adjustments,
    badges,
    recentWorkouts: workoutLogs.slice(0, 8),
    recentProgress: progressLogs.slice(-8),
  };
}

async function generateWeeklyReport(user, requestId) {
  const analysis = await analyzeProgress(user, requestId);
  const weekStart = new Date(Date.now() - 6 * 86400000).toISOString().slice(0, 10);

  const summaryText = `Weekly Summary (${weekStart}): Completed ${analysis.metrics.workoutsLast7Days}/${analysis.metrics.targetDaysPerWeek} planned sessions (${analysis.metrics.consistencyScore}% consistency). Logged ${analysis.metrics.totalMinutes30d} training minutes over the past 30 days.`;

  const report = await fitnessRepo.saveWeeklyReport(user.id, {
    weekStart,
    workoutsCount: analysis.metrics.workoutsLast7Days,
    totalMinutes: analysis.metrics.totalMinutes30d,
    consistencyScore: analysis.metrics.consistencyScore,
    summaryText,
    recommendations: analysis.adjustments,
    generationMode: 'algorithmic_engine',
  });

  return { report, analysis };
}

// ---------------------------------------------------------------------------
// 6. AI NATURAL-LANGUAGE SMART SEARCH
// ---------------------------------------------------------------------------
async function smartSearch(user, query, requestId) {
  const q = query.trim().toLowerCase();
  const [exercises, products, plans] = await Promise.all([
    fitnessRepo.listExercises({}),
    fetchLiveProducts(user, requestId),
    fetchMembershipPlans(user, requestId),
  ]);

  const muscles = ['chest', 'back', 'biceps', 'triceps', 'legs', 'shoulders', 'core'];
  const matchedMuscles = muscles.filter((m) => q.includes(m));
  const wantsWorkout = /workout|exercise|muscle|train|beginner|plan|routine|build|strength|fat/.test(q) || matchedMuscles.length > 0;
  const wantsProducts = /product|supplement|protein|creatine|dumbbell|band|home|buy|gear|shirt|pants|equipment/.test(q);
  const wantsMemberships = /membership|plan|price|affordable|cheap|basic|pro|elite|join|subscription/.test(q);

  const matchedExercises = exercises
    .filter((ex) => {
      if (matchedMuscles.length > 0 && !matchedMuscles.includes(ex.muscle_group)) return false;
      if (q.includes('beginner') && ex.difficulty !== 'beginner') return false;
      if (q.includes('home') && !['bodyweight', 'dumbbell', 'resistance_band', 'kettlebell'].includes(ex.equipment)) return false;
      if (matchedMuscles.length > 0 || q.includes('beginner') || q.includes('home')) return true;
      return (
        ex.name.toLowerCase().includes(q) ||
        ex.muscle_group.toLowerCase().includes(q) ||
        ex.instructions.toLowerCase().includes(q)
      );
    })
    .slice(0, 8);

  const matchedProducts = products
    .filter((p) => {
      if (q.includes('home')) {
        return (p.tags || '').toLowerCase().includes('home') || p.category === 'Equipment';
      }
      if (q.includes('affordable') || q.includes('cheap') || q.includes('budget')) {
        return Number(p.price) <= 2000;
      }
      return (
        p.name.toLowerCase().includes(q) ||
        (p.description || '').toLowerCase().includes(q) ||
        (p.category || '').toLowerCase().includes(q) ||
        (p.tags || '').toLowerCase().includes(q) ||
        wantsProducts
      );
    })
    .sort((a, b) => (q.includes('affordable') ? a.price - b.price : b.quantity - a.quantity))
    .slice(0, 6);

  const matchedPlans = plans
    .filter((pl) => wantsMemberships || pl.name.toLowerCase().includes(q))
    .sort((a, b) => (q.includes('affordable') || q.includes('cheap') ? a.price_monthly - b.price_monthly : 0));

  const intentSummary = [];
  if (matchedMuscles.length) intentSummary.push(`Muscle focus: ${matchedMuscles.join(', ')}`);
  if (q.includes('beginner')) intentSummary.push('Level: beginner-friendly');
  if (q.includes('home')) intentSummary.push('Environment: home workout');
  if (q.includes('affordable') || q.includes('cheap')) intentSummary.push('Filter: budget-friendly');

  return {
    query,
    intent: {
      wantsWorkout,
      wantsProducts,
      wantsMemberships,
      tags: intentSummary,
      suggestedWorkoutPreset: wantsWorkout
        ? {
            fitnessGoal: q.includes('fat') || q.includes('lose') ? 'fat_loss' : 'muscle_gain',
            experienceLevel: q.includes('beginner') ? 'beginner' : 'intermediate',
            availableEquipment: q.includes('home') ? ['bodyweight', 'dumbbell', 'resistance_band'] : ['barbell', 'dumbbell', 'bodyweight'],
            targetMuscles: matchedMuscles,
          }
        : null,
    },
    results: {
      exercises: matchedExercises,
      products: matchedProducts,
      membershipPlans: matchedPlans,
    },
  };
}

module.exports = {
  NUTRITION_DISCLAIMER,
  computeMifflinStJeor,
  generateNutritionPlan,
  generateWorkoutPlan,
  chatWithCoach,
  recommendProducts,
  analyzeProgress,
  generateWeeklyReport,
  smartSearch,
};
