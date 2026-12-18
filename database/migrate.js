const mysql = require('mysql2/promise');
const { config } = require('../services/shared/config');

async function columnExists(conn, dbName, tableName, columnName) {
  const [rows] = await conn.query(
    `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [dbName, tableName, columnName]
  );
  return rows.length > 0;
}

async function addColumnIfMissing(conn, dbName, tableName, columnName, definition) {
  const exists = await columnExists(conn, dbName, tableName, columnName);
  if (!exists) {
    await conn.query(`ALTER TABLE \`${dbName}\`.\`${tableName}\` ADD COLUMN \`${columnName}\` ${definition}`);
    console.log(`  + Added column ${dbName}.${tableName}.${columnName}`);
  }
}

async function indexExists(conn, dbName, tableName, indexName) {
  const [rows] = await conn.query(
    `SELECT 1 FROM INFORMATION_SCHEMA.STATISTICS
     WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND INDEX_NAME = ?`,
    [dbName, tableName, indexName]
  );
  return rows.length > 0;
}

async function addIndexIfMissing(conn, dbName, tableName, indexName, ddl) {
  const exists = await indexExists(conn, dbName, tableName, indexName);
  if (!exists) {
    await conn.query(`ALTER TABLE \`${dbName}\`.\`${tableName}\` ADD ${ddl}`);
    console.log(`  + Added index ${dbName}.${tableName}.${indexName}`);
  }
}

async function migrate() {
  const conn = await mysql.createConnection({
    host: config.db.host,
    port: config.db.port,
    user: config.db.user,
    password: config.db.password,
    multipleStatements: true,
  });

  try {
    const authDb = config.db.authDb;
    const storeDb = config.db.storeDb;
    const aiDb = config.db.aiDb;

    // -------------------------------------------------------------------------
    // 1. AUTH & MEMBERSHIP SERVICE DATABASE (user_registration)
    // -------------------------------------------------------------------------
    console.log(`Migrating Auth/Membership DB: ${authDb}`);
    await conn.query(`CREATE DATABASE IF NOT EXISTS \`${authDb}\``);
    await conn.query(`
      CREATE TABLE IF NOT EXISTS \`${authDb}\`.users (
        id INT AUTO_INCREMENT PRIMARY KEY,
        username VARCHAR(100) NOT NULL,
        email VARCHAR(100) NOT NULL,
        password VARCHAR(255) NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        role ENUM('user','admin') DEFAULT 'user'
      )
    `);
    await addIndexIfMissing(conn, authDb, 'users', 'idx_users_email', 'INDEX idx_users_email (email)');

    await conn.query(`
      CREATE TABLE IF NOT EXISTS \`${authDb}\`.user_profiles (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL UNIQUE,
        age INT NULL,
        gender ENUM('male','female','other') DEFAULT 'male',
        height_cm DECIMAL(5,2) NULL,
        weight_kg DECIMAL(5,2) NULL,
        target_weight_kg DECIMAL(5,2) NULL,
        activity_level DECIMAL(4,3) DEFAULT 1.550,
        fitness_goal ENUM('fat_loss','muscle_gain','strength','endurance','general_fitness') DEFAULT 'general_fitness',
        experience_level ENUM('beginner','intermediate','advanced') DEFAULT 'beginner',
        dietary_preference ENUM('balanced','high_protein','vegetarian','vegan','keto') DEFAULT 'balanced',
        available_equipment JSON NULL,
        preferred_days_per_week TINYINT DEFAULT 4,
        workout_duration_mins SMALLINT DEFAULT 60,
        injuries_or_notes TEXT NULL,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        FOREIGN KEY (user_id) REFERENCES \`${authDb}\`.users(id) ON DELETE CASCADE
      )
    `);

    await conn.query(`
      CREATE TABLE IF NOT EXISTS \`${authDb}\`.membership_plans (
        id INT AUTO_INCREMENT PRIMARY KEY,
        slug VARCHAR(64) NOT NULL UNIQUE,
        name VARCHAR(100) NOT NULL,
        tier ENUM('basic','pro','elite') NOT NULL,
        price_monthly DECIMAL(10,2) NOT NULL,
        duration_days INT NOT NULL DEFAULT 30,
        description TEXT NULL,
        features_json JSON NOT NULL,
        is_active TINYINT(1) DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    await conn.query(`
      CREATE TABLE IF NOT EXISTS \`${authDb}\`.user_memberships (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        plan_id INT NOT NULL,
        status ENUM('pending_payment','active','expired','cancelled') DEFAULT 'pending_payment',
        start_date DATETIME NULL,
        end_date DATETIME NULL,
        auto_renew TINYINT(1) DEFAULT 1,
        payment_reference VARCHAR(128) NULL,
        amount_paid DECIMAL(10,2) DEFAULT 0.00,
        reminder_sent_at DATETIME NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_um_user_status (user_id, status),
        INDEX idx_um_end_date (end_date),
        FOREIGN KEY (user_id) REFERENCES \`${authDb}\`.users(id) ON DELETE CASCADE,
        FOREIGN KEY (plan_id) REFERENCES \`${authDb}\`.membership_plans(id)
      )
    `);

    await conn.query(`
      CREATE TABLE IF NOT EXISTS \`${authDb}\`.notifications (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        type ENUM('membership_renewal','workout_reminder','order_update','weekly_report','system') DEFAULT 'system',
        title VARCHAR(200) NOT NULL,
        message TEXT NOT NULL,
        channel ENUM('in_app','email_simulated','email_sent') DEFAULT 'in_app',
        is_read TINYINT(1) DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_notif_user_read (user_id, is_read),
        FOREIGN KEY (user_id) REFERENCES \`${authDb}\`.users(id) ON DELETE CASCADE
      )
    `);

    // -------------------------------------------------------------------------
    // 2. STORE, ORDER & PAYMENT SERVICE DATABASE (gym_store)
    // -------------------------------------------------------------------------
    console.log(`Migrating Store/Payment DB: ${storeDb}`);
    await conn.query(`CREATE DATABASE IF NOT EXISTS \`${storeDb}\``);

    await conn.query(`
      CREATE TABLE IF NOT EXISTS \`${storeDb}\`.store_products (
        id INT AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        description TEXT,
        price DECIMAL(10,2) NOT NULL,
        image_url VARCHAR(255),
        quantity INT DEFAULT 0,
        category VARCHAR(50),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await addColumnIfMissing(conn, storeDb, 'store_products', 'low_stock_threshold', 'INT NOT NULL DEFAULT 5');
    await addColumnIfMissing(conn, storeDb, 'store_products', 'target_goals', 'JSON NULL');
    await addColumnIfMissing(conn, storeDb, 'store_products', 'tags', 'VARCHAR(255) NULL');
    await addColumnIfMissing(conn, storeDb, 'store_products', 'updated_at', 'TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP');
    await addIndexIfMissing(conn, storeDb, 'store_products', 'idx_sp_category', 'INDEX idx_sp_category (category)');

    await conn.query(`
      CREATE TABLE IF NOT EXISTS \`${storeDb}\`.manual_orders (
        id INT AUTO_INCREMENT PRIMARY KEY,
        email VARCHAR(255),
        address TEXT,
        transaction_id VARCHAR(255),
        total_price DECIMAL(10,2),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await addColumnIfMissing(conn, storeDb, 'manual_orders', 'user_id', 'INT NULL');
    await addColumnIfMissing(conn, storeDb, 'manual_orders', 'payment_method', "VARCHAR(32) NOT NULL DEFAULT 'manual'");
    await addColumnIfMissing(conn, storeDb, 'manual_orders', 'payment_status', "ENUM('pending','paid','failed','refunded') NOT NULL DEFAULT 'paid'");
    await addColumnIfMissing(conn, storeDb, 'manual_orders', 'payment_intent_id', 'VARCHAR(128) NULL');
    await addColumnIfMissing(conn, storeDb, 'manual_orders', 'currency', "VARCHAR(10) NOT NULL DEFAULT 'INR'");
    await addIndexIfMissing(conn, storeDb, 'manual_orders', 'idx_mo_user_id', 'INDEX idx_mo_user_id (user_id)');
    await addIndexIfMissing(conn, storeDb, 'manual_orders', 'idx_mo_email', 'INDEX idx_mo_email (email)');

    await conn.query(`
      CREATE TABLE IF NOT EXISTS \`${storeDb}\`.manual_order_items (
        id INT AUTO_INCREMENT PRIMARY KEY,
        order_id INT,
        product_name VARCHAR(255),
        price DECIMAL(10,2),
        quantity INT,
        FOREIGN KEY (order_id) REFERENCES \`${storeDb}\`.manual_orders(id)
      )
    `);
    await addColumnIfMissing(conn, storeDb, 'manual_order_items', 'product_id', 'INT NULL');

    // Backfill product_id on legacy order items safely where name matches
    await conn.query(`
      UPDATE \`${storeDb}\`.manual_order_items moi
      JOIN \`${storeDb}\`.store_products sp ON moi.product_name = sp.name
      SET moi.product_id = sp.id
      WHERE moi.product_id IS NULL
    `);

    await conn.query(`
      CREATE TABLE IF NOT EXISTS \`${storeDb}\`.payment_transactions (
        id INT AUTO_INCREMENT PRIMARY KEY,
        idempotency_key VARCHAR(100) NOT NULL UNIQUE,
        reference_type ENUM('store_order','membership') NOT NULL,
        reference_id INT NOT NULL,
        user_id INT NULL,
        user_email VARCHAR(255) NOT NULL,
        gateway ENUM('stripe','sandbox_upi','sandbox_card','sandbox_qr') NOT NULL,
        gateway_intent_id VARCHAR(128) NOT NULL UNIQUE,
        amount DECIMAL(10,2) NOT NULL,
        currency VARCHAR(10) NOT NULL DEFAULT 'INR',
        status ENUM('intent_created','requires_action','succeeded','failed','refunded') NOT NULL DEFAULT 'intent_created',
        signature_hash VARCHAR(128) NULL,
        metadata_json JSON NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_pt_user (user_id),
        INDEX idx_pt_ref (reference_type, reference_id)
      )
    `);

    await conn.query(`
      CREATE TABLE IF NOT EXISTS \`${storeDb}\`.reviews (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NULL,
        author_name VARCHAR(120) NOT NULL,
        product_id INT NULL,
        rating TINYINT NOT NULL,
        comment TEXT NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_reviews_product (product_id),
        INDEX idx_reviews_created (created_at)
      )
    `);

    await conn.query(`
      CREATE TABLE IF NOT EXISTS \`${storeDb}\`.inventory_alerts (
        id INT AUTO_INCREMENT PRIMARY KEY,
        product_id INT NOT NULL,
        product_name VARCHAR(255) NOT NULL,
        current_quantity INT NOT NULL,
        threshold INT NOT NULL,
        severity ENUM('low_stock','out_of_stock') NOT NULL,
        is_resolved TINYINT(1) DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        resolved_at TIMESTAMP NULL,
        INDEX idx_ia_resolved (is_resolved),
        FOREIGN KEY (product_id) REFERENCES \`${storeDb}\`.store_products(id) ON DELETE CASCADE
      )
    `);

    // -------------------------------------------------------------------------
    // 3. FITNESS & AI INTELLIGENCE SERVICE DATABASE (elite_fitness_ai)
    // -------------------------------------------------------------------------
    console.log(`Migrating Fitness/AI DB: ${aiDb}`);
    await conn.query(`CREATE DATABASE IF NOT EXISTS \`${aiDb}\``);

    await conn.query(`
      CREATE TABLE IF NOT EXISTS \`${aiDb}\`.exercises (
        id INT AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(120) NOT NULL UNIQUE,
        muscle_group ENUM('chest','back','biceps','triceps','legs','shoulders','core','full_body') NOT NULL,
        equipment ENUM('bodyweight','barbell','dumbbell','machine','cable','resistance_band','kettlebell') NOT NULL,
        difficulty ENUM('beginner','intermediate','advanced') DEFAULT 'beginner',
        goal_tags JSON NULL,
        video_url VARCHAR(255) NULL,
        instructions TEXT NOT NULL,
        default_sets TINYINT DEFAULT 3,
        default_reps VARCHAR(32) DEFAULT '8-12',
        default_rest_sec SMALLINT DEFAULT 60,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_ex_muscle (muscle_group),
        INDEX idx_ex_equip (equipment)
      )
    `);

    await conn.query(`
      CREATE TABLE IF NOT EXISTS \`${aiDb}\`.workout_plans (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        title VARCHAR(180) NOT NULL,
        fitness_goal VARCHAR(64) NOT NULL,
        experience_level VARCHAR(32) NOT NULL,
        equipment_available JSON NOT NULL,
        duration_mins SMALLINT NOT NULL,
        days_per_week TINYINT NOT NULL,
        target_muscles JSON NULL,
        weekly_progression TEXT NULL,
        generation_mode ENUM('ai_llm','algorithmic_engine') NOT NULL DEFAULT 'algorithmic_engine',
        is_active TINYINT(1) DEFAULT 1,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_wp_user (user_id, created_at)
      )
    `);

    await conn.query(`
      CREATE TABLE IF NOT EXISTS \`${aiDb}\`.workout_plan_days (
        id INT AUTO_INCREMENT PRIMARY KEY,
        plan_id INT NOT NULL,
        day_number TINYINT NOT NULL,
        day_name VARCHAR(64) NOT NULL,
        focus_muscles VARCHAR(120) NOT NULL,
        exercises_json JSON NOT NULL,
        FOREIGN KEY (plan_id) REFERENCES \`${aiDb}\`.workout_plans(id) ON DELETE CASCADE
      )
    `);

    await conn.query(`
      CREATE TABLE IF NOT EXISTS \`${aiDb}\`.workout_logs (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        plan_id INT NULL,
        workout_title VARCHAR(160) NOT NULL,
        muscle_group VARCHAR(64) NULL,
        duration_mins SMALLINT NOT NULL,
        exercises_completed JSON NULL,
        calories_burned SMALLINT NULL,
        perceived_effort TINYINT DEFAULT 7,
        notes TEXT NULL,
        logged_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_wl_user_date (user_id, logged_at)
      )
    `);

    await conn.query(`
      CREATE TABLE IF NOT EXISTS \`${aiDb}\`.nutrition_plans (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        title VARCHAR(160) NOT NULL,
        goal VARCHAR(64) NOT NULL,
        dietary_preference VARCHAR(64) NOT NULL DEFAULT 'balanced',
        bmr INT NOT NULL,
        tdee INT NOT NULL,
        target_calories INT NOT NULL,
        protein_g INT NOT NULL,
        carbs_g INT NOT NULL,
        fat_g INT NOT NULL,
        disclaimer TEXT NOT NULL,
        generation_mode ENUM('ai_llm','algorithmic_engine') NOT NULL DEFAULT 'algorithmic_engine',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_np_user (user_id, created_at)
      )
    `);

    await conn.query(`
      CREATE TABLE IF NOT EXISTS \`${aiDb}\`.meal_records (
        id INT AUTO_INCREMENT PRIMARY KEY,
        nutrition_plan_id INT NOT NULL,
        meal_slot ENUM('breakfast','lunch','snack','dinner') NOT NULL,
        meal_name VARCHAR(180) NOT NULL,
        ingredients_notes TEXT NULL,
        calories INT NOT NULL,
        protein_g INT NOT NULL,
        carbs_g INT NOT NULL,
        fat_g INT NOT NULL,
        FOREIGN KEY (nutrition_plan_id) REFERENCES \`${aiDb}\`.nutrition_plans(id) ON DELETE CASCADE
      )
    `);

    await conn.query(`
      CREATE TABLE IF NOT EXISTS \`${aiDb}\`.progress_logs (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        weight_kg DECIMAL(5,2) NULL,
        body_fat_pct DECIMAL(4,1) NULL,
        chest_cm DECIMAL(5,2) NULL,
        waist_cm DECIMAL(5,2) NULL,
        arms_cm DECIMAL(5,2) NULL,
        resting_hr SMALLINT NULL,
        energy_level TINYINT NULL,
        notes TEXT NULL,
        logged_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_pl_user_date (user_id, logged_at)
      )
    `);

    await conn.query(`
      CREATE TABLE IF NOT EXISTS \`${aiDb}\`.ai_conversations (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        title VARCHAR(180) NOT NULL DEFAULT 'Fitness Coach Session',
        context_snapshot JSON NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        INDEX idx_ac_user (user_id, updated_at)
      )
    `);

    await conn.query(`
      CREATE TABLE IF NOT EXISTS \`${aiDb}\`.ai_messages (
        id INT AUTO_INCREMENT PRIMARY KEY,
        conversation_id INT NOT NULL,
        role ENUM('user','assistant','system') NOT NULL,
        content TEXT NOT NULL,
        metadata_json JSON NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        FOREIGN KEY (conversation_id) REFERENCES \`${aiDb}\`.ai_conversations(id) ON DELETE CASCADE
      )
    `);

    await conn.query(`
      CREATE TABLE IF NOT EXISTS \`${aiDb}\`.badges (
        id INT AUTO_INCREMENT PRIMARY KEY,
        slug VARCHAR(64) NOT NULL UNIQUE,
        name VARCHAR(100) NOT NULL,
        description VARCHAR(255) NOT NULL,
        icon VARCHAR(64) NOT NULL
      )
    `);

    await conn.query(`
      CREATE TABLE IF NOT EXISTS \`${aiDb}\`.user_badges (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        badge_id INT NOT NULL,
        earned_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        UNIQUE KEY uq_user_badge (user_id, badge_id),
        FOREIGN KEY (badge_id) REFERENCES \`${aiDb}\`.badges(id) ON DELETE CASCADE
      )
    `);

    await conn.query(`
      CREATE TABLE IF NOT EXISTS \`${aiDb}\`.weekly_reports (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        week_start DATE NOT NULL,
        workouts_count INT NOT NULL DEFAULT 0,
        total_minutes INT NOT NULL DEFAULT 0,
        consistency_score TINYINT NOT NULL DEFAULT 0,
        summary_text TEXT NOT NULL,
        recommendations_json JSON NULL,
        generation_mode ENUM('ai_llm','algorithmic_engine') NOT NULL DEFAULT 'algorithmic_engine',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_wr_user (user_id, week_start)
      )
    `);

    console.log('✅ All microservice database migrations completed successfully.');
  } finally {
    await conn.end();
  }
}

if (require.main === module) {
  migrate().catch((err) => {
    console.error('Migration failed:', err);
    process.exit(1);
  });
}

module.exports = { migrate };
