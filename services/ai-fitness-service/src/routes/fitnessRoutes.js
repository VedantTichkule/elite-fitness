const express = require('express');
const ctrl = require('../controllers/fitnessController');
const { requireAuth } = require('../../../shared/auth');
const { validateBody } = require('../../../shared/validate');

const router = express.Router();

// Public exercise library & AI status & Natural-Language Smart Search
router.get('/exercises', ctrl.listExercises);
router.get('/ai/status', ctrl.aiStatus);
router.get('/search', ctrl.smartSearch);

// AI Recommendations (works personalized if logged in, general if guest)
router.get('/ai/recommendations/products', ctrl.productRecommendations);

// Public Mifflin-St Jeor calculator (stateless) + authenticated AI Nutrition Plans
router.post('/nutrition/calculate', validateBody(ctrl.nutritionGenSchema), ctrl.calculateNutrition);
router.post('/ai/nutrition/generate', requireAuth, validateBody(ctrl.nutritionGenSchema), ctrl.generateNutrition);
router.get('/nutrition/plans', requireAuth, ctrl.listNutritionPlans);
router.patch('/nutrition/meals/:id', requireAuth, validateBody(ctrl.mealUpdateSchema), ctrl.updateMeal);

// AI Workout Generator & Logs
router.post('/ai/workouts/generate', requireAuth, validateBody(ctrl.workoutGenSchema), ctrl.generateWorkout);
router.get('/workouts/plans', requireAuth, ctrl.listWorkouts);
router.post('/workouts/logs', requireAuth, validateBody(ctrl.workoutLogSchema), ctrl.logWorkout);
router.get('/workouts/logs', requireAuth, ctrl.listWorkoutLogs);

// Progress Analyst, Weekly Reports & Badges
router.post('/progress/logs', requireAuth, validateBody(ctrl.progressLogSchema), ctrl.logProgress);
router.get('/ai/progress/analyze', requireAuth, ctrl.progressAnalysis);
router.post('/ai/reports/weekly', requireAuth, ctrl.generateWeeklyReport);
router.get('/ai/reports/weekly', requireAuth, ctrl.listWeeklyReports);

// AI Personal Fitness Coach
router.post('/ai/coach/chat', requireAuth, validateBody(ctrl.coachChatSchema), ctrl.coachChat);
router.get('/ai/coach/conversations', requireAuth, ctrl.listConversations);
router.get('/ai/coach/conversations/:id', requireAuth, ctrl.getConversation);

module.exports = router;
