const bcrypt = require('bcrypt');
const authRepo = require('../repositories/authRepo');
const { signAccessToken } = require('../../../shared/auth');
const { callService } = require('../../../shared/httpClient');
const { config } = require('../../../shared/config');
const { ConflictError, UnauthorizedError, NotFoundError, ValidationError } = require('../../../shared/errors');

async function registerUser({ username, email, password, confirm_password }) {
  if (confirm_password !== undefined && password !== confirm_password) {
    throw new ValidationError('Passwords do not match');
  }

  const existing = await authRepo.findUserByEmail(email.toLowerCase());
  if (existing) {
    throw new ConflictError('An account with this email already exists');
  }

  const passwordHash = await bcrypt.hash(password, 10);
  const user = await authRepo.createUser({
    username: username.trim(),
    email: email.toLowerCase().trim(),
    passwordHash,
    role: 'user',
  });

  // Create default fitness profile & welcome notification
  await authRepo.upsertProfile(user.id, {});
  await authRepo.createNotification({
    userId: user.id,
    type: 'system',
    title: 'Welcome to EliteFitness AI',
    message: 'Complete your fitness profile to unlock tailored AI workouts, meal plans, and store recommendations.',
  });

  const token = signAccessToken(user);
  return { user, token };
}

async function loginUser({ email, password }) {
  const userRow = await authRepo.findUserByEmail(email.toLowerCase().trim());
  if (!userRow) {
    throw new UnauthorizedError('Invalid email or password');
  }

  const isMatch = await bcrypt.compare(password, userRow.password);
  if (!isMatch) {
    throw new UnauthorizedError('Invalid email or password');
  }

  const user = {
    id: userRow.id,
    username: userRow.username,
    email: userRow.email,
    role: userRow.role,
    created_at: userRow.created_at,
  };
  const token = signAccessToken(user);
  const profile = await authRepo.getProfileByUserId(user.id);
  const membership = await authRepo.getCurrentMembership(user.id);

  return { user, token, profile, membership };
}

async function getCurrentUserContext(userId) {
  const user = await authRepo.findUserById(userId);
  if (!user) throw new NotFoundError('User not found');
  const profile = await authRepo.getProfileByUserId(userId);
  const membership = await authRepo.getCurrentMembership(userId);
  return { user, profile, membership };
}

async function startMembershipCheckout({ user, planId, gateway = 'auto', idempotencyKey, requestId }) {
  const plan = await authRepo.getMembershipPlan(planId);
  if (!plan) {
    throw new NotFoundError('Membership plan not found');
  }

  const membershipId = await authRepo.createPendingMembership({
    userId: user.id,
    planId: plan.id,
    amount: plan.price_monthly,
  });

  // Delegate payment intent creation to Store/Payment microservice via HTTP
  const paymentResponse = await callService(
    `${config.services.storeUrl}/internal/payments/create-intent`,
    {
      method: 'POST',
      user,
      requestId,
      body: {
        referenceType: 'membership',
        referenceId: membershipId,
        amount: plan.price_monthly,
        currency: 'INR',
        description: `EliteFitness ${plan.name} (${plan.duration_days} days)`,
        gateway,
        idempotencyKey: idempotencyKey || `mem_${user.id}_${membershipId}_${Date.now()}`,
      },
    }
  );

  return {
    membershipId,
    plan,
    payment: paymentResponse.data,
  };
}

async function runRenewalCheck(logger) {
  const expiring = await authRepo.findExpiringMemberships(7);
  let reminded = 0;

  for (const item of expiring) {
    const channel = config.smtp.host ? 'email_sent' : 'email_simulated';
    const endDateStr = new Date(item.end_date).toLocaleDateString('en-IN');
    await authRepo.createNotification({
      userId: item.user_id,
      type: 'membership_renewal',
      title: `Membership Renewal Reminder (${item.plan_name})`,
      message: `Hi ${item.username}, your ${item.plan_name} membership expires on ${endDateStr}. Renew early to keep uninterrupted AI Coach access.`,
      channel,
    });
    await authRepo.markRenewalReminderSent(item.id);
    reminded++;
    if (logger) {
      logger.info('Membership renewal reminder dispatched', {
        userId: item.user_id,
        email: item.email,
        channel,
        endDate: endDateStr,
      });
    }
  }

  return { checked: expiring.length, reminded };
}

module.exports = {
  registerUser,
  loginUser,
  getCurrentUserContext,
  startMembershipCheckout,
  runRenewalCheck,
};
