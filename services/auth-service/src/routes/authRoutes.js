const express = require('express');
const ctrl = require('../controllers/authController');
const { requireAuth, requireAdmin, requireInternalKey } = require('../../../shared/auth');
const { validateBody } = require('../../../shared/validate');

const router = express.Router();

// Standard v1 Auth routes (exposed via Gateway at /api/v1/auth/* and /api/v1/*)
router.post('/auth/register', validateBody(ctrl.registerSchema), ctrl.register);
router.post('/auth/login', validateBody(ctrl.loginSchema), ctrl.login);
router.post('/auth/logout', ctrl.logout);
router.get('/auth/me', requireAuth, ctrl.me);
router.get('/auth/session', ctrl.checkSession);

// Backward-compatible legacy auth aliases
router.post('/register', validateBody(ctrl.registerSchema), ctrl.register);
router.post('/login', validateBody(ctrl.loginSchema), ctrl.login);
router.post('/logout', ctrl.logout);
router.get('/check-session', ctrl.checkSession);
router.get('/current-user', ctrl.checkSession);

// Profile
router.get('/profile', requireAuth, ctrl.getProfile);
router.put('/profile', requireAuth, validateBody(ctrl.profileSchema), ctrl.updateProfile);

// Memberships
router.get('/memberships/plans', ctrl.listPlans);
router.get('/memberships/me', requireAuth, ctrl.getMyMembership);
router.post('/memberships/checkout', requireAuth, validateBody(ctrl.membershipCheckoutSchema), ctrl.checkoutMembership);
router.post('/memberships/cancel', requireAuth, ctrl.cancelMyMembership);

// Notifications
router.get('/notifications', requireAuth, ctrl.listNotifications);
router.post('/notifications/:id/read', requireAuth, ctrl.readNotification);

// Admin
router.get('/admin/users', requireAdmin, ctrl.adminListUsers);
router.get('/admin/analytics', requireAdmin, ctrl.adminAnalytics);
router.post('/admin/renewals/run', requireAdmin, ctrl.adminTriggerRenewals);

// Internal service-to-service routes
router.get('/internal/users/:id', requireInternalKey, ctrl.internalGetUser);
router.get('/internal/plans', requireInternalKey, ctrl.internalListPlans);
router.post('/internal/memberships/:id/activate', requireInternalKey, ctrl.internalActivateMembership);

module.exports = router;
