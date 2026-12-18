const { createDbPool, withTransaction } = require('../../../shared/db');
const { config } = require('../../../shared/config');

const pool = createDbPool(config.db.authDb);

async function findUserByEmail(email) {
  const [rows] = await pool.query('SELECT id, username, email, password, role, created_at FROM users WHERE email = ? LIMIT 1', [email]);
  return rows[0] || null;
}

async function findUserById(id) {
  const [rows] = await pool.query('SELECT id, username, email, role, created_at FROM users WHERE id = ? LIMIT 1', [id]);
  return rows[0] || null;
}

async function createUser({ username, email, passwordHash, role = 'user' }) {
  const [result] = await pool.query(
    'INSERT INTO users (username, email, password, role) VALUES (?, ?, ?, ?)',
    [username, email, passwordHash, role]
  );
  return findUserById(result.insertId);
}

async function getProfileByUserId(userId) {
  const [rows] = await pool.query('SELECT * FROM user_profiles WHERE user_id = ? LIMIT 1', [userId]);
  if (!rows[0]) return null;
  const row = rows[0];
  let equipment = row.available_equipment;
  if (typeof equipment === 'string') {
    try { equipment = JSON.parse(equipment); } catch { equipment = []; }
  }
  return { ...row, available_equipment: equipment || [] };
}

async function upsertProfile(userId, data) {
  const existing = await getProfileByUserId(userId);
  const equipmentJson = JSON.stringify(data.available_equipment ?? existing?.available_equipment ?? ['bodyweight']);

  await pool.query(
    `INSERT INTO user_profiles (
      user_id, age, gender, height_cm, weight_kg, target_weight_kg, activity_level,
      fitness_goal, experience_level, dietary_preference, available_equipment,
      preferred_days_per_week, workout_duration_mins, injuries_or_notes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON DUPLICATE KEY UPDATE
      age = COALESCE(VALUES(age), age),
      gender = COALESCE(VALUES(gender), gender),
      height_cm = COALESCE(VALUES(height_cm), height_cm),
      weight_kg = COALESCE(VALUES(weight_kg), weight_kg),
      target_weight_kg = COALESCE(VALUES(target_weight_kg), target_weight_kg),
      activity_level = COALESCE(VALUES(activity_level), activity_level),
      fitness_goal = COALESCE(VALUES(fitness_goal), fitness_goal),
      experience_level = COALESCE(VALUES(experience_level), experience_level),
      dietary_preference = COALESCE(VALUES(dietary_preference), dietary_preference),
      available_equipment = VALUES(available_equipment),
      preferred_days_per_week = COALESCE(VALUES(preferred_days_per_week), preferred_days_per_week),
      workout_duration_mins = COALESCE(VALUES(workout_duration_mins), workout_duration_mins),
      injuries_or_notes = COALESCE(VALUES(injuries_or_notes), injuries_or_notes)`,
    [
      userId,
      data.age ?? null,
      data.gender ?? 'male',
      data.height_cm ?? null,
      data.weight_kg ?? null,
      data.target_weight_kg ?? null,
      data.activity_level ?? 1.55,
      data.fitness_goal ?? 'general_fitness',
      data.experience_level ?? 'beginner',
      data.dietary_preference ?? 'balanced',
      equipmentJson,
      data.preferred_days_per_week ?? 4,
      data.workout_duration_mins ?? 60,
      data.injuries_or_notes ?? null,
    ]
  );

  return getProfileByUserId(userId);
}

async function listMembershipPlans() {
  const [rows] = await pool.query('SELECT * FROM membership_plans WHERE is_active = 1 ORDER BY price_monthly ASC');
  return rows.map((r) => ({
    ...r,
    price_monthly: Number(r.price_monthly),
    features: typeof r.features_json === 'string' ? JSON.parse(r.features_json) : r.features_json,
  }));
}

async function getMembershipPlan(planIdOrSlug) {
  const [rows] = await pool.query(
    'SELECT * FROM membership_plans WHERE (id = ? OR slug = ?) AND is_active = 1 LIMIT 1',
    [Number(planIdOrSlug) || 0, String(planIdOrSlug)]
  );
  if (!rows[0]) return null;
  const r = rows[0];
  return {
    ...r,
    price_monthly: Number(r.price_monthly),
    features: typeof r.features_json === 'string' ? JSON.parse(r.features_json) : r.features_json,
  };
}

async function getCurrentMembership(userId) {
  const [rows] = await pool.query(
    `SELECT um.*, mp.slug, mp.name AS plan_name, mp.tier, mp.price_monthly, mp.features_json
     FROM user_memberships um
     JOIN membership_plans mp ON mp.id = um.plan_id
     WHERE um.user_id = ?
     ORDER BY FIELD(um.status, 'active', 'pending_payment', 'expired', 'cancelled'), um.created_at DESC
     LIMIT 1`,
    [userId]
  );
  if (!rows[0]) return null;
  const r = rows[0];
  return {
    ...r,
    price_monthly: Number(r.price_monthly),
    amount_paid: Number(r.amount_paid),
    features: typeof r.features_json === 'string' ? JSON.parse(r.features_json) : r.features_json,
  };
}

async function createPendingMembership({ userId, planId, amount }) {
  const [result] = await pool.query(
    `INSERT INTO user_memberships (user_id, plan_id, status, amount_paid) VALUES (?, ?, 'pending_payment', ?)`,
    [userId, planId, amount]
  );
  return result.insertId;
}

async function activateMembership(membershipId, paymentReference) {
  return withTransaction(pool, async (conn) => {
    const [rows] = await conn.query(
      `SELECT um.*, mp.duration_days, mp.name AS plan_name
       FROM user_memberships um
       JOIN membership_plans mp ON mp.id = um.plan_id
       WHERE um.id = ? FOR UPDATE`,
      [membershipId]
    );
    if (!rows[0]) return null;
    const m = rows[0];

    // Expire any previous active memberships for this user
    await conn.query(
      `UPDATE user_memberships SET status = 'expired' WHERE user_id = ? AND status = 'active' AND id <> ?`,
      [m.user_id, membershipId]
    );

    await conn.query(
      `UPDATE user_memberships
       SET status = 'active',
           start_date = NOW(),
           end_date = DATE_ADD(NOW(), INTERVAL ? DAY),
           payment_reference = ?
       WHERE id = ?`,
      [m.duration_days, paymentReference, membershipId]
    );

    await conn.query(
      `INSERT INTO notifications (user_id, type, title, message, channel)
       VALUES (?, 'membership_renewal', ?, ?, 'in_app')`,
      [
        m.user_id,
        `${m.plan_name} Activated`,
        `Your ${m.plan_name} membership is now active for ${m.duration_days} days. Reference: ${paymentReference}`,
      ]
    );

    const [updated] = await conn.query(
      `SELECT um.*, mp.slug, mp.name AS plan_name, mp.tier
       FROM user_memberships um JOIN membership_plans mp ON mp.id = um.plan_id
       WHERE um.id = ?`,
      [membershipId]
    );
    return updated[0];
  });
}

async function cancelMembership(userId) {
  const [result] = await pool.query(
    `UPDATE user_memberships SET status = 'cancelled', auto_renew = 0
     WHERE user_id = ? AND status = 'active'`,
    [userId]
  );
  return result.affectedRows > 0;
}

async function createNotification({ userId, type = 'system', title, message, channel = 'in_app' }) {
  const [result] = await pool.query(
    'INSERT INTO notifications (user_id, type, title, message, channel) VALUES (?, ?, ?, ?, ?)',
    [userId, type, title, message, channel]
  );
  return result.insertId;
}

async function listNotifications(userId, limit = 20) {
  const [rows] = await pool.query(
    'SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC LIMIT ?',
    [userId, limit]
  );
  return rows;
}

async function markNotificationRead(userId, notificationId) {
  const [result] = await pool.query(
    'UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?',
    [notificationId, userId]
  );
  return result.affectedRows > 0;
}

async function findExpiringMemberships(daysAhead = 7) {
  const [rows] = await pool.query(
    `SELECT um.id, um.user_id, um.end_date, mp.name AS plan_name, u.email, u.username
     FROM user_memberships um
     JOIN membership_plans mp ON mp.id = um.plan_id
     JOIN users u ON u.id = um.user_id
     WHERE um.status = 'active'
       AND um.end_date BETWEEN NOW() AND DATE_ADD(NOW(), INTERVAL ? DAY)
       AND (um.reminder_sent_at IS NULL OR um.reminder_sent_at < DATE_SUB(NOW(), INTERVAL 3 DAY))`,
    [daysAhead]
  );
  return rows;
}

async function markRenewalReminderSent(membershipId) {
  await pool.query('UPDATE user_memberships SET reminder_sent_at = NOW() WHERE id = ?', [membershipId]);
}

async function listUsers({ page = 1, limit = 20, search = '' }) {
  const offset = (page - 1) * limit;
  const where = search ? 'WHERE u.username LIKE ? OR u.email LIKE ?' : '';
  const params = search ? [`%${search}%`, `%${search}%`] : [];

  const [countRows] = await pool.query(`SELECT COUNT(*) AS total FROM users u ${where}`, params);
  const [rows] = await pool.query(
    `SELECT u.id, u.username, u.email, u.role, u.created_at,
            (SELECT mp.name FROM user_memberships um JOIN membership_plans mp ON mp.id = um.plan_id
             WHERE um.user_id = u.id AND um.status = 'active' ORDER BY um.end_date DESC LIMIT 1) AS active_plan
     FROM users u ${where}
     ORDER BY u.created_at DESC
     LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );

  return { users: rows, total: countRows[0].total, page, limit };
}

async function getAdminStats() {
  const [[userStats]] = await pool.query(
    `SELECT COUNT(*) AS totalUsers,
            SUM(CASE WHEN role = 'admin' THEN 1 ELSE 0 END) AS adminCount,
            SUM(CASE WHEN created_at >= DATE_SUB(NOW(), INTERVAL 30 DAY) THEN 1 ELSE 0 END) AS newUsers30d
     FROM users`
  );
  const [[membershipStats]] = await pool.query(
    `SELECT SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS activeMemberships,
            SUM(CASE WHEN status = 'active' AND end_date <= DATE_ADD(NOW(), INTERVAL 7 DAY) THEN 1 ELSE 0 END) AS expiringSoon,
            COALESCE(SUM(CASE WHEN status = 'active' THEN amount_paid ELSE 0 END), 0) AS activeMembershipRevenue
     FROM user_memberships`
  );
  const [planBreakdown] = await pool.query(
    `SELECT mp.name, mp.tier, COUNT(um.id) AS subscribers
     FROM membership_plans mp
     LEFT JOIN user_memberships um ON um.plan_id = mp.id AND um.status = 'active'
     GROUP BY mp.id`
  );

  return {
    users: userStats,
    memberships: {
      activeMemberships: Number(membershipStats.activeMemberships || 0),
      expiringSoon: Number(membershipStats.expiringSoon || 0),
      activeMembershipRevenue: Number(membershipStats.activeMembershipRevenue || 0),
    },
    planBreakdown,
  };
}

module.exports = {
  pool,
  findUserByEmail,
  findUserById,
  createUser,
  getProfileByUserId,
  upsertProfile,
  listMembershipPlans,
  getMembershipPlan,
  getCurrentMembership,
  createPendingMembership,
  activateMembership,
  cancelMembership,
  createNotification,
  listNotifications,
  markNotificationRead,
  findExpiringMemberships,
  markRenewalReminderSent,
  listUsers,
  getAdminStats,
};
