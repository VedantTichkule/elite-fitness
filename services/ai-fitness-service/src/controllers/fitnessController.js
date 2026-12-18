const { z } = require('zod');
const fitnessRepo = require('../repositories/fitnessRepo');
const intelligenceService = require('../services/intelligenceService');
const aiProvider = require('../services/aiProvider');
const { asyncHandler, NotFoundError } = require('../../../shared/errors');

const workoutGenSchema = z.object({
  fitnessGoal: z.enum(['fat_loss', 'muscle_gain', 'strength', 'endurance', 'general_fitness']).default('muscle_gain'),
  experienceLevel: z.enum(['beginner', 'intermediate', 'advanced']).default('beginner'),
  availableEquipment: z.array(z.string()).default(['bodyweight', 'dumbbell']),
  durationMins: z.coerce.number().int().min(15).max(150).default(45),
  daysPerWeek: z.coerce.number().int().min(1).max(7).default(4),
  targetMuscles: z.array(z.string()).default([]),
});

const workoutLogSchema = z.object({
  plan_id: z.coerce.number().int().positive().optional().nullable(),
  workout_title: z.string().min(2).max(160),
  muscle_group: z.string().max(64).optional(),
  duration_mins: z.coerce.number().int().min(5).max(300),
  exercises_completed: z.array(z.any()).optional(),
  calories_burned: z.coerce.number().int().min(10).max(3000).optional(),
  perceived_effort: z.coerce.number().int().min(1).max(10).default(7),
  notes: z.string().max(500).optional(),
});

const nutritionGenSchema = z.object({
  age: z.coerce.number().int().min(12).max(100),
  gender: z.enum(['male', 'female', 'other']).default('male'),
  weightKg: z.coerce.number().min(25).max(300),
  heightCm: z.coerce.number().min(100).max(250),
  activityLevel: z.coerce.number().min(1.1).max(2.2).default(1.55),
  goal: z.enum(['fat_loss', 'muscle_gain', 'strength', 'endurance', 'general_fitness']).default('general_fitness'),
  dietaryPreference: z.enum(['balanced', 'high_protein', 'vegetarian', 'vegan', 'keto']).default('balanced'),
});

const mealUpdateSchema = z.object({
  meal_name: z.string().min(2).max(180).optional(),
  ingredients_notes: z.string().max(400).optional(),
  calories: z.coerce.number().int().min(50).max(3000).optional(),
  protein_g: z.coerce.number().int().min(0).max(300).optional(),
  carbs_g: z.coerce.number().int().min(0).max(400).optional(),
  fat_g: z.coerce.number().int().min(0).max(200).optional(),
});

const progressLogSchema = z.object({
  weight_kg: z.coerce.number().min(25).max(300).optional(),
  body_fat_pct: z.coerce.number().min(3).max(60).optional(),
  chest_cm: z.coerce.number().min(40).max(200).optional(),
  waist_cm: z.coerce.number().min(40).max(200).optional(),
  arms_cm: z.coerce.number().min(15).max(80).optional(),
  resting_hr: z.coerce.number().int().min(30).max(150).optional(),
  energy_level: z.coerce.number().int().min(1).max(10).optional(),
  notes: z.string().max(500).optional(),
});

const coachChatSchema = z.object({
  conversationId: z.coerce.number().int().positive().optional().nullable(),
  message: z.string().min(1).max(1500),
});

const listExercises = asyncHandler(async (req, res) => {
  const exercises = await fitnessRepo.listExercises({
    muscleGroup: req.query.muscle,
    equipment: req.query.equipment,
    difficulty: req.query.difficulty,
    search: req.query.search,
  });
  res.json({ success: true, exercises });
});

const aiStatus = asyncHandler(async (_req, res) => {
  res.json({ success: true, ...aiProvider.getAiStatus() });
});

const generateWorkout = asyncHandler(async (req, res) => {
  const result = await intelligenceService.generateWorkoutPlan(req.user, req.body);
  res.status(201).json({ success: true, ...result });
});

const listWorkouts = asyncHandler(async (req, res) => {
  const plans = await fitnessRepo.listWorkoutPlans(req.user.id);
  res.json({ success: true, plans });
});

const logWorkout = asyncHandler(async (req, res) => {
  const log = await fitnessRepo.logWorkout(req.user.id, req.body);
  const badges = await fitnessRepo.listUserBadges(req.user.id);
  res.status(201).json({ success: true, log, badges });
});

const listWorkoutLogs = asyncHandler(async (req, res) => {
  const logs = await fitnessRepo.listWorkoutLogs(req.user.id);
  res.json({ success: true, logs });
});

const calculateNutrition = asyncHandler(async (req, res) => {
  const macros = intelligenceService.computeMifflinStJeor(req.body);
  res.json({ success: true, macros, disclaimer: intelligenceService.NUTRITION_DISCLAIMER });
});

const generateNutrition = asyncHandler(async (req, res) => {
  const result = await intelligenceService.generateNutritionPlan(req.user, req.body);
  res.status(201).json({ success: true, ...result });
});

const listNutritionPlans = asyncHandler(async (req, res) => {
  const plans = await fitnessRepo.listNutritionPlans(req.user.id);
  res.json({ success: true, plans, disclaimer: intelligenceService.NUTRITION_DISCLAIMER });
});

const updateMeal = asyncHandler(async (req, res) => {
  const meal = await fitnessRepo.updateMealRecord(req.user.id, Number(req.params.id), req.body);
  if (!meal) throw new NotFoundError('Meal record not found');
  res.json({ success: true, meal });
});

const logProgress = asyncHandler(async (req, res) => {
  const entry = await fitnessRepo.logProgress(req.user.id, req.body);
  const badges = await fitnessRepo.listUserBadges(req.user.id);
  res.status(201).json({ success: true, entry, badges });
});

const progressAnalysis = asyncHandler(async (req, res) => {
  const analysis = await intelligenceService.analyzeProgress(req.user, req.requestId);
  res.json({ success: true, ...analysis });
});

const generateWeeklyReport = asyncHandler(async (req, res) => {
  const result = await intelligenceService.generateWeeklyReport(req.user, req.requestId);
  res.status(201).json({ success: true, ...result });
});

const listWeeklyReports = asyncHandler(async (req, res) => {
  const reports = await fitnessRepo.listWeeklyReports(req.user.id);
  res.json({ success: true, reports });
});

const coachChat = asyncHandler(async (req, res) => {
  const result = await intelligenceService.chatWithCoach(req.user, req.body, req.requestId);
  res.json({ success: true, ...result });
});

const listConversations = asyncHandler(async (req, res) => {
  const conversations = await fitnessRepo.listConversations(req.user.id);
  res.json({ success: true, conversations });
});

const getConversation = asyncHandler(async (req, res) => {
  const data = await fitnessRepo.getConversationMessages(req.user.id, Number(req.params.id));
  if (!data) throw new NotFoundError('Conversation not found');
  res.json({ success: true, ...data });
});

const productRecommendations = asyncHandler(async (req, res) => {
  const result = await intelligenceService.recommendProducts(
    req.user,
    { query: req.query.q || '', currentProductId: req.query.productId },
    req.requestId
  );
  res.json({ success: true, ...result });
});

const smartSearch = asyncHandler(async (req, res) => {
  const q = (req.query.q || '').trim();
  if (!q) {
    return res.json({ success: true, query: '', intent: {}, results: { exercises: [], products: [], membershipPlans: [] } });
  }
  const data = await intelligenceService.smartSearch(req.user, q, req.requestId);
  return res.json({ success: true, ...data });
});

module.exports = {
  workoutGenSchema,
  workoutLogSchema,
  nutritionGenSchema,
  mealUpdateSchema,
  progressLogSchema,
  coachChatSchema,
  listExercises,
  aiStatus,
  generateWorkout,
  listWorkouts,
  logWorkout,
  listWorkoutLogs,
  calculateNutrition,
  generateNutrition,
  listNutritionPlans,
  updateMeal,
  logProgress,
  progressAnalysis,
  generateWeeklyReport,
  listWeeklyReports,
  coachChat,
  listConversations,
  getConversation,
  productRecommendations,
  smartSearch,
};
