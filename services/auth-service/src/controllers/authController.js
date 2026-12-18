const { z } = require('zod');
const authRepo = require('../repositories/authRepo');
const authService = require('../services/authService');
const { config } = require('../../../shared/config');
const { asyncHandler, NotFoundError } = require('../../../shared/errors');

const registerSchema = z.object({
  username: z.string().min(2).max(100),
  email: z.string().email().max(100),
  password: z.string().min(6).max(100),
  confirm_password: z.string().optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const profileSchema = z.object({
  age: z.coerce.number().int().min(12).max(100).optional(),
  gender: z.enum(['male', 'female', 'other']).optional(),
  height_cm: z.coerce.number().min(100).max(250).optional(),
  weight_kg: z.coerce.number().min(25).max(300).optional(),
  target_weight_kg: z.coerce.number().min(25).max(300).optional(),
  activity_level: z.coerce.number().min(1.1).max(2.2).optional(),
  fitness_goal: z.enum(['fat_loss', 'muscle_gain', 'strength', 'endurance', 'general_fitness']).optional(),
  experience_level: z.enum(['beginner', 'intermediate', 'advanced']).optional(),
  dietary_preference: z.enum(['balanced', 'high_protein', 'vegetarian', 'vegan', 'keto']).optional(),
  available_equipment: z.array(z.string()).optional(),
  preferred_days_per_week: z.coerce.number().int().min(1).max(7).optional(),
  workout_duration_mins: z.coerce.number().int().min(15).max(180).optional(),
  injuries_or_notes: z.string().max(500).optional().nullable(),
});

const membershipCheckoutSchema = z.object({
  planId: z.union([z.number().int().positive(), z.string().min(1)]),
  gateway: z.enum(['auto', 'stripe', 'sandbox_upi', 'sandbox_card', 'sandbox_qr']).optional().default('auto'),
  idempotencyKey: z.string().max(100).optional(),
});

function setAuthCookie(res, token) {
  res.cookie('ef_token', token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.nodeEnv === 'production',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });
}

const register = asyncHandler(async (req, res) => {
  const { user, token } = await authService.registerUser(req.body);
  setAuthCookie(res, token);
  res.status(201).json({
    success: true,
    message: 'User registered successfully!',
    token,
    user,
  });
});

const login = asyncHandler(async (req, res) => {
  const { user, token, profile, membership } = await authService.loginUser(req.body);
  setAuthCookie(res, token);
  res.json({
    success: true,
    message: 'Login successful!',
    token,
    user,
    profile,
    membership,
  });
});

const logout = asyncHandler(async (_req, res) => {
  res.clearCookie('ef_token');
  res.json({ success: true, message: 'Logged out successfully' });
});

const me = asyncHandler(async (req, res) => {
  const ctx = await authService.getCurrentUserContext(req.user.id);
  res.json({ success: true, loggedIn: true, ...ctx });
});

const checkSession = asyncHandler(async (req, res) => {
  if (!req.user?.id) {
    return res.json({ success: true, loggedIn: false, user: null });
  }
  const ctx = await authService.getCurrentUserContext(req.user.id);
  return res.json({ success: true, loggedIn: true, ...ctx });
});

const getProfile = asyncHandler(async (req, res) => {
  const profile = await authRepo.getProfileByUserId(req.user.id);
  res.json({ success: true, profile });
});

const updateProfile = asyncHandler(async (req, res) => {
  const profile = await authRepo.upsertProfile(req.user.id, req.body);
  res.json({ success: true, message: 'Profile updated', profile });
});

const listPlans = asyncHandler(async (_req, res) => {
  const plans = await authRepo.listMembershipPlans();
  res.json({ success: true, plans });
});

const getMyMembership = asyncHandler(async (req, res) => {
  const membership = await authRepo.getCurrentMembership(req.user.id);
  res.json({ success: true, membership });
});

const checkoutMembership = asyncHandler(async (req, res) => {
  const result = await authService.startMembershipCheckout({
    user: req.user,
    planId: req.body.planId,
    gateway: req.body.gateway,
    idempotencyKey: req.body.idempotencyKey,
    requestId: req.requestId,
  });
  res.status(201).json({ success: true, data: result });
});

const cancelMyMembership = asyncHandler(async (req, res) => {
  const cancelled = await authRepo.cancelMembership(req.user.id);
  if (!cancelled) {
    throw new NotFoundError('No active membership found to cancel');
  }
  res.json({ success: true, message: 'Membership cancelled' });
});

const listNotifications = asyncHandler(async (req, res) => {
  const notifications = await authRepo.listNotifications(req.user.id);
  res.json({ success: true, notifications });
});

const readNotification = asyncHandler(async (req, res) => {
  const ok = await authRepo.markNotificationRead(req.user.id, Number(req.params.id));
  if (!ok) throw new NotFoundError('Notification not found');
  res.json({ success: true });
});

// Internal endpoints for sibling microservices
const internalGetUser = asyncHandler(async (req, res) => {
  const ctx = await authService.getCurrentUserContext(Number(req.params.id));
  res.json({ success: true, data: ctx });
});

const internalActivateMembership = asyncHandler(async (req, res) => {
  const membership = await authRepo.activateMembership(
    Number(req.params.id),
    req.body.paymentReference || 'VERIFIED'
  );
  if (!membership) throw new NotFoundError('Membership record not found');
  res.json({ success: true, data: membership });
});

const internalListPlans = asyncHandler(async (_req, res) => {
  const plans = await authRepo.listMembershipPlans();
  res.json({ success: true, data: plans });
});

// Admin endpoints
const adminListUsers = asyncHandler(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page || '1', 10));
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit || '20', 10)));
  const search = (req.query.search || '').trim();
  const result = await authRepo.listUsers({ page, limit, search });
  res.json({ success: true, ...result });
});

const adminAnalytics = asyncHandler(async (_req, res) => {
  const stats = await authRepo.getAdminStats();
  res.json({ success: true, stats });
});

const adminTriggerRenewals = asyncHandler(async (req, res) => {
  const result = await authService.runRenewalCheck(req.app.get('logger'));
  res.json({ success: true, ...result });
});

module.exports = {
  registerSchema,
  loginSchema,
  profileSchema,
  membershipCheckoutSchema,
  register,
  login,
  logout,
  me,
  checkSession,
  getProfile,
  updateProfile,
  listPlans,
  getMyMembership,
  checkoutMembership,
  cancelMyMembership,
  listNotifications,
  readNotification,
  internalGetUser,
  internalActivateMembership,
  internalListPlans,
  adminListUsers,
  adminAnalytics,
  adminTriggerRenewals,
};
