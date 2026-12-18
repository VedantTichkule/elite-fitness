const mysql = require('mysql2/promise');
const { config } = require('../services/shared/config');

async function seed() {
  const conn = await mysql.createConnection({
    host: config.db.host,
    port: config.db.port,
    user: config.db.user,
    password: config.db.password,
  });

  try {
    const authDb = config.db.authDb;
    const storeDb = config.db.storeDb;
    const aiDb = config.db.aiDb;

    // 1. Seed Membership Plans
    const plans = [
      {
        slug: 'basic',
        name: 'Basic Pass',
        tier: 'basic',
        price_monthly: 999.0,
        duration_days: 30,
        description: 'Essential gym floor access, safety guides, and basic calorie calculator.',
        features_json: JSON.stringify([
          'Full gym floor & equipment access',
          'Exercise video library access',
          'Mifflin-St Jeor calorie & macro calculator',
          'Standard workout schedule templates',
        ]),
      },
      {
        slug: 'pro',
        name: 'Pro Performance',
        tier: 'pro',
        price_monthly: 1999.0,
        duration_days: 30,
        description: 'Personalized workout & nutrition planning with progress analytics.',
        features_json: JSON.stringify([
          'Everything in Basic Pass',
          'Custom Workout & Nutrition Plan Builder',
          'Progress & Body Measurement Analytics',
          '5% Store member discount insight',
          'Priority trainer Q&A access',
        ]),
      },
      {
        slug: 'elite',
        name: 'Elite AI Ecosystem',
        tier: 'elite',
        price_monthly: 3499.0,
        duration_days: 30,
        description: 'Full AI Fitness Coach, adaptive programming, nutrition plans & VIP perks.',
        features_json: JSON.stringify([
          'Everything in Pro Performance',
          '24/7 AI Personal Fitness Coach with memory',
          'AI Adaptive Weekly Progress Reports',
          'Smart Nutrition & Meal Swap Engine',
          'Unlimited group classes & recovery zone',
        ]),
      },
    ];

    for (const p of plans) {
      await conn.query(
        `INSERT INTO \`${authDb}\`.membership_plans (slug, name, tier, price_monthly, duration_days, description, features_json)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE name=VALUES(name), price_monthly=VALUES(price_monthly), description=VALUES(description), features_json=VALUES(features_json)`,
        [p.slug, p.name, p.tier, p.price_monthly, p.duration_days, p.description, p.features_json]
      );
    }

    // 2. Enrich existing 7 store_products with target_goals & tags (preserve existing price & quantity!)
    const productMetadata = [
      { name: 'Whey Protein', goals: ['muscle_gain', 'strength', 'fat_loss'], tags: 'protein,supplement,recovery,post-workout' },
      { name: 'Whey Protein (Chocolate)', goals: ['muscle_gain', 'strength'], tags: 'protein,chocolate,supplement,muscle' },
      { name: 'Creatine', goals: ['strength', 'muscle_gain'], tags: 'creatine,power,strength,supplement' },
      { name: 'Dumbbells', goals: ['muscle_gain', 'strength', 'general_fitness'], tags: 'home-workout,weights,strength,equipment' },
      { name: 'Resistance Bands', goals: ['fat_loss', 'general_fitness', 'endurance'], tags: 'home-workout,mobility,beginner,portable,equipment' },
      { name: 'Gym Shirt', goals: ['general_fitness', 'endurance', 'fat_loss'], tags: 'apparel,breathable,training' },
      { name: 'Track Pants', goals: ['general_fitness', 'endurance', 'fat_loss'], tags: 'apparel,mobility,leg-day' },
    ];

    for (const pm of productMetadata) {
      await conn.query(
        `UPDATE \`${storeDb}\`.store_products SET target_goals = ?, tags = ? WHERE name = ?`,
        [JSON.stringify(pm.goals), pm.tags, pm.name]
      );
    }

    // Add 3 additional in-stock products if not already present (leaves existing 7 products intact)
    const extraProducts = [
      {
        name: 'Plant Protein Isolate',
        description: 'Clean pea & brown rice protein blend (24g protein/serving) for lean muscle recovery.',
        price: 3200.0,
        image_url: './stock/whey protein.png',
        quantity: 16,
        category: 'Supplements',
        goals: ['muscle_gain', 'fat_loss', 'general_fitness'],
        tags: 'vegan,protein,supplement,recovery,dairy-free',
      },
      {
        name: 'Adjustable Kettlebell 16kg',
        description: 'Compact cast-iron kettlebell ideal for home HIIT, swings, and functional strength.',
        price: 2600.0,
        image_url: './stock/dumbbels.png',
        quantity: 12,
        category: 'Equipment',
        goals: ['fat_loss', 'endurance', 'strength'],
        tags: 'home-workout,kettlebell,hiit,full-body,equipment',
      },
      {
        name: 'Pre-Workout Electrolytes',
        description: 'Zero-sugar hydration and citrulline endurance complex for intense sessions.',
        price: 1450.0,
        image_url: './stock/cretaine.png',
        quantity: 20,
        category: 'Supplements',
        goals: ['endurance', 'strength', 'fat_loss'],
        tags: 'pre-workout,hydration,energy,supplement',
      },
    ];

    for (const ep of extraProducts) {
      const [existing] = await conn.query(
        `SELECT id FROM \`${storeDb}\`.store_products WHERE name = ?`,
        [ep.name]
      );
      if (existing.length === 0) {
        await conn.query(
          `INSERT INTO \`${storeDb}\`.store_products (name, description, price, image_url, quantity, category, target_goals, tags)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [ep.name, ep.description, ep.price, ep.image_url, ep.quantity, ep.category, JSON.stringify(ep.goals), ep.tags]
        );
      }
    }

    // Create initial inventory alerts for any low/out-of-stock products if no unresolved alert exists
    const [lowProducts] = await conn.query(
      `SELECT id, name, quantity, low_stock_threshold FROM \`${storeDb}\`.store_products WHERE quantity <= low_stock_threshold`
    );
    for (const lp of lowProducts) {
      const [openAlert] = await conn.query(
        `SELECT id FROM \`${storeDb}\`.inventory_alerts WHERE product_id = ? AND is_resolved = 0`,
        [lp.id]
      );
      if (openAlert.length === 0) {
        await conn.query(
          `INSERT INTO \`${storeDb}\`.inventory_alerts (product_id, product_name, current_quantity, threshold, severity)
           VALUES (?, ?, ?, ?, ?)`,
          [lp.id, lp.name, lp.quantity, lp.low_stock_threshold, lp.quantity <= 0 ? 'out_of_stock' : 'low_stock']
        );
      }
    }

    // 3. Seed Exercises (preserving & linking existing ./stock/ videos)
    const exercises = [
      ['Push Ups', 'chest', 'bodyweight', 'beginner', ['muscle_gain', 'fat_loss', 'general_fitness'], './stock/pushups.mov', 'Keep a rigid plank line, lower chest to just above the floor with elbows at 45 degrees, and press back up.', 3, '10-15', 60],
      ['Bench Press', 'chest', 'barbell', 'intermediate', ['strength', 'muscle_gain'], './stock/Benchpress2.mp4', 'Retract shoulder blades, grip bar slightly wider than shoulders, lower under control to mid-chest, and drive feet into the floor.', 4, '6-10', 90],
      ['Incline Dumbbell Press', 'chest', 'dumbbell', 'intermediate', ['muscle_gain', 'strength'], './stock/incline press.mov', 'Set bench to 30-45 degrees, press dumbbells up without locking elbows aggressively, control the 2-second eccentric.', 3, '8-12', 75],
      ['Resistance Band Chest Fly', 'chest', 'resistance_band', 'beginner', ['muscle_gain', 'general_fitness'], './stock/pushup.jpg', 'Anchor band behind torso, maintain a slight elbow bend, and bring hands together smoothly in front of chest.', 3, '12-15', 45],
      ['Deadlift', 'back', 'barbell', 'advanced', ['strength', 'muscle_gain'], './stock/dead lift.mp4', 'Brace core tightly, keep bar over mid-foot with neutral spine, push floor away and lock hips at the top.', 4, '5-8', 120],
      ['Pull Ups', 'back', 'bodyweight', 'intermediate', ['strength', 'muscle_gain', 'general_fitness'], './stock/pull ups.mov', 'Hang with depressed shoulders, pull chest toward bar driving elbows down and back, lower smoothly.', 3, '6-10', 90],
      ['Resistance Band Row', 'back', 'resistance_band', 'beginner', ['general_fitness', 'fat_loss'], './stock/back.mp4', 'Anchor band at chest height, squeeze shoulder blades together at the end of each pull.', 3, '12-15', 45],
      ['Barbell Curl', 'biceps', 'barbell', 'beginner', ['muscle_gain', 'strength'], './stock/Barbell curl.mov', 'Keep elbows pinned beside torso, curl without swinging lower back, and control the lowering phase.', 3, '8-12', 60],
      ['Hammer Curl', 'biceps', 'dumbbell', 'beginner', ['muscle_gain', 'general_fitness'], './stock/hammer curl2.mp4', 'Use a neutral palms-facing-in grip to target brachialis and forearms cleanly.', 3, '10-12', 60],
      ['Tricep Dips', 'triceps', 'bodyweight', 'intermediate', ['muscle_gain', 'strength'], './stock/tricpes dips.mp4', 'Keep shoulders down away from ears, lower until upper arms are parallel to floor, press to lockout.', 3, '8-12', 75],
      ['Band Tricep Pushdown', 'triceps', 'resistance_band', 'beginner', ['general_fitness', 'muscle_gain'], null, 'Anchor band overhead, tuck elbows to ribs, and extend forearms downward.', 3, '12-15', 45],
      ['Leg Press', 'legs', 'machine', 'beginner', ['muscle_gain', 'strength'], './stock/leg press.mp4', 'Place feet shoulder-width on sled, lower until knees reach 90 degrees without lifting lower back off pad.', 4, '10-12', 90],
      ['Bodyweight Squats', 'legs', 'bodyweight', 'beginner', ['fat_loss', 'general_fitness', 'endurance'], null, 'Sit hips back and down keeping knees tracking over toes and chest upright.', 3, '15-20', 45],
      ['Goblet Squat', 'legs', 'dumbbell', 'beginner', ['muscle_gain', 'fat_loss', 'strength'], null, 'Hold dumbbell vertically at chest, brace core, and squat deep with controlled tempo.', 3, '10-12', 60],
      ['Shoulder Press', 'shoulders', 'dumbbell', 'beginner', ['muscle_gain', 'strength'], './stock/shoulder press.mov', 'Brace core so ribs do not flare, press weights overhead in a slight arc until arms align with ears.', 3, '8-12', 75],
      ['Plank Hold', 'core', 'bodyweight', 'beginner', ['fat_loss', 'general_fitness', 'endurance'], null, 'Stack elbows beneath shoulders, squeeze glutes and abs, hold a neutral spine for time.', 3, '45-60s', 45],
    ];

    for (const ex of exercises) {
      await conn.query(
        `INSERT INTO \`${aiDb}\`.exercises (name, muscle_group, equipment, difficulty, goal_tags, video_url, instructions, default_sets, default_reps, default_rest_sec)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE video_url=VALUES(video_url), instructions=VALUES(instructions), goal_tags=VALUES(goal_tags)`,
        [ex[0], ex[1], ex[2], ex[3], JSON.stringify(ex[4]), ex[5], ex[6], ex[7], ex[8], ex[9]]
      );
    }

    // 4. Seed Achievement Badges
    const badges = [
      ['first_workout', 'First Rep Logged', 'Completed and logged your very first workout session.', 'trophy'],
      ['five_workouts', 'Momentum Builder', 'Logged 5 completed workouts on EliteFitness.', 'flame'],
      ['ten_workouts', 'Iron Consistency', 'Logged 10 completed workouts across your training journey.', 'medal'],
      ['progress_tracker', 'Data Driven', 'Recorded body metrics in the Progress Analyst.', 'chart'],
      ['ai_architect', 'AI Strategist', 'Generated a personalized AI Workout or Nutrition plan.', 'sparkles'],
    ];

    for (const b of badges) {
      await conn.query(
        `INSERT INTO \`${aiDb}\`.badges (slug, name, description, icon)
         VALUES (?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE name=VALUES(name), description=VALUES(description), icon=VALUES(icon)`,
        b
      );
    }

    console.log('✅ Seed completed successfully.');
  } finally {
    await conn.end();
  }
}

if (require.main === module) {
  seed().catch((err) => {
    console.error('Seed failed:', err);
    process.exit(1);
  });
}

module.exports = { seed };
