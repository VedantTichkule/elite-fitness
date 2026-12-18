const { z } = require('zod');
const storeRepo = require('../repositories/storeRepo');
const paymentService = require('../services/paymentService');
const { asyncHandler, NotFoundError, ValidationError } = require('../../../shared/errors');

const itemSchema = z.object({
  product_id: z.coerce.number().int().positive().nullable().optional(),
  product_name: z.string().min(1).max(255).optional(),
  quantity: z.coerce.number().int().min(1).max(50).default(1),
}).refine((d) => d.product_id || d.product_name, { message: 'product_id or product_name is required' });

const createIntentSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address'),
  address: z.string().trim().min(3, 'Delivery address must be at least 3 characters').max(500),
  items: z.array(itemSchema).min(1, 'Cart cannot be empty'),
  gateway: z.enum(['auto', 'stripe', 'sandbox_upi', 'sandbox_card', 'sandbox_qr']).default('auto'),
  idempotencyKey: z.string().max(100).optional(),
});

const confirmPaymentSchema = z.object({
  paymentIntentId: z.string().min(5).max(128),
  clientSecret: z.string().optional(),
  paymentProof: z.object({
    upiId: z.string().max(120).optional(),
    cardLast4: z.string().max(4).optional(),
    qrConfirmed: z.boolean().optional(),
  }).optional(),
});

const reviewSchema = z.object({
  rating: z.coerce.number().int().min(1).max(5),
  comment: z.string().min(3).max(1000),
  product_id: z.coerce.number().int().positive().optional().nullable(),
});

const createProductSchema = z.object({
  name: z.string().min(2).max(255),
  description: z.string().max(1000).optional(),
  price: z.coerce.number().positive(),
  image_url: z.string().max(255).optional(),
  quantity: z.coerce.number().int().min(0).default(10),
  category: z.string().min(2).max(50),
  low_stock_threshold: z.coerce.number().int().min(1).max(100).default(5),
  target_goals: z.array(z.string()).optional(),
  tags: z.string().max(255).optional(),
});

const restockSchema = z.object({
  quantity: z.coerce.number().int().min(0).max(10000),
});

const listProducts = asyncHandler(async (req, res) => {
  const result = await storeRepo.listProducts({
    category: req.query.category,
    search: req.query.search,
    inStockOnly: req.query.inStock === 'true',
    sort: req.query.sort,
    page: Math.max(1, parseInt(req.query.page || '1', 10)),
    limit: Math.min(50, Math.max(1, parseInt(req.query.limit || '24', 10))),
  });
  res.json({ success: true, ...result });
});

// Legacy-compatible GET /products (returns raw array)
const legacyListProducts = asyncHandler(async (_req, res) => {
  const { products } = await storeRepo.listProducts({ limit: 100 });
  res.json(products);
});

const getProduct = asyncHandler(async (req, res) => {
  const product = await storeRepo.getProductById(Number(req.params.id));
  if (!product) throw new NotFoundError('Product not found');
  const related = await storeRepo.getRelatedProducts(product.id);
  res.json({ success: true, product, related });
});

const checkStock = asyncHandler(async (req, res) => {
  const items = req.body?.items;
  if (!Array.isArray(items) || items.length === 0) {
    throw new ValidationError('items array is required');
  }
  const results = await storeRepo.checkStock(items);
  const outOfStock = results.filter((r) => r.requested > r.available);
  if (outOfStock.length > 0) {
    return res.status(400).json({
      success: false,
      error: 'Some items are out of stock',
      items: outOfStock,
    });
  }
  return res.json({ success: true, items: results });
});

const paymentConfig = asyncHandler(async (_req, res) => {
  res.json({ success: true, ...paymentService.getGatewayModeInfo() });
});

const createPaymentIntent = asyncHandler(async (req, res) => {
  const data = await paymentService.createStoreCheckoutIntent({
    user: req.user || null,
    email: req.body.email,
    address: req.body.address,
    items: req.body.items,
    gateway: req.body.gateway,
    idempotencyKey: req.body.idempotencyKey,
  });
  res.status(201).json({ success: true, data });
});

const confirmPayment = asyncHandler(async (req, res) => {
  const result = await paymentService.confirmPayment({
    paymentIntentId: req.body.paymentIntentId,
    clientSecret: req.body.clientSecret,
    paymentProof: req.body.paymentProof,
    requestId: req.requestId,
  });
  res.json({ success: true, message: 'Payment verified and confirmed', data: result });
});

const stripeWebhook = asyncHandler(async (req, res) => {
  const sig = req.headers['stripe-signature'];
  const result = await paymentService.handleStripeWebhook(req.body, sig, req.requestId);
  res.json(result);
});

// Legacy-compatible /manual-checkout upgraded to server-computed pricing & transactional row locking
const legacyManualCheckout = asyncHandler(async (req, res) => {
  const { email, address, cartItems, transaction_id } = req.body;
  if (!email || !address || !Array.isArray(cartItems) || cartItems.length === 0) {
    throw new ValidationError('Missing required checkout data (email, address, cartItems)');
  }
  const intent = await paymentService.createStoreCheckoutIntent({
    user: req.user || null,
    email,
    address,
    items: cartItems,
    gateway: 'sandbox_qr',
    idempotencyKey: transaction_id || undefined,
  });
  const confirmed = await paymentService.confirmPayment({
    paymentIntentId: intent.paymentIntentId,
    clientSecret: intent.clientSecret,
    paymentProof: { qrConfirmed: true },
    requestId: req.requestId,
  });
  res.json({
    success: true,
    message: 'Order placed successfully',
    order_id: confirmed.order.id,
    total_price: confirmed.order.total_price,
    transaction_id: intent.paymentIntentId,
  });
});

const myOrders = asyncHandler(async (req, res) => {
  const orders = await storeRepo.getOrdersForUser(req.user);
  res.json({ success: true, orders });
});

const getOrder = asyncHandler(async (req, res) => {
  const order = await storeRepo.getOrderById(Number(req.params.id));
  if (!order) throw new NotFoundError('Order not found');
  if (req.user.role !== 'admin' && order.user_id !== req.user.id && order.email !== req.user.email) {
    throw new NotFoundError('Order not found');
  }
  res.json({ success: true, order });
});

const listReviews = asyncHandler(async (_req, res) => {
  const reviews = await storeRepo.listReviews(24);
  res.json({ success: true, reviews });
});

const createReview = asyncHandler(async (req, res) => {
  const review = await storeRepo.createReview({
    userId: req.user.id,
    authorName: req.user.username,
    productId: req.body.product_id || null,
    rating: req.body.rating,
    comment: req.body.comment.trim(),
  });
  res.status(201).json({ success: true, review });
});

// Internal routes
const internalProducts = asyncHandler(async (_req, res) => {
  const { products } = await storeRepo.listProducts({ limit: 100 });
  res.json({ success: true, data: products });
});

const internalCreatePaymentIntent = asyncHandler(async (req, res) => {
  const data = await paymentService.createMembershipPaymentIntent({
    user: req.user,
    referenceType: req.body.referenceType,
    referenceId: req.body.referenceId,
    amount: req.body.amount,
    currency: req.body.currency,
    description: req.body.description,
    gateway: req.body.gateway,
    idempotencyKey: req.body.idempotencyKey,
  });
  res.status(201).json({ success: true, data });
});

// Admin routes
const adminCreateProduct = asyncHandler(async (req, res) => {
  const product = await storeRepo.createProduct(req.body);
  res.status(201).json({ success: true, product });
});

const adminRestockProduct = asyncHandler(async (req, res) => {
  const product = await storeRepo.updateProductStock(Number(req.params.id), req.body.quantity);
  if (!product) throw new NotFoundError('Product not found');
  res.json({ success: true, product });
});

const adminInventoryAlerts = asyncHandler(async (req, res) => {
  const alerts = await storeRepo.listInventoryAlerts(req.query.all === 'true');
  res.json({ success: true, alerts });
});

const adminResolveAlert = asyncHandler(async (req, res) => {
  const ok = await storeRepo.resolveAlert(Number(req.params.id));
  if (!ok) throw new NotFoundError('Alert not found');
  res.json({ success: true });
});

const adminListOrders = asyncHandler(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page || '1', 10));
  const result = await storeRepo.listAllOrders(page, 20);
  res.json({ success: true, ...result });
});

const adminStoreAnalytics = asyncHandler(async (_req, res) => {
  const stats = await storeRepo.getStoreAnalytics();
  res.json({ success: true, stats });
});

module.exports = {
  createIntentSchema,
  confirmPaymentSchema,
  reviewSchema,
  createProductSchema,
  restockSchema,
  listProducts,
  legacyListProducts,
  getProduct,
  checkStock,
  paymentConfig,
  createPaymentIntent,
  confirmPayment,
  stripeWebhook,
  legacyManualCheckout,
  myOrders,
  getOrder,
  listReviews,
  createReview,
  internalProducts,
  internalCreatePaymentIntent,
  adminCreateProduct,
  adminRestockProduct,
  adminInventoryAlerts,
  adminResolveAlert,
  adminListOrders,
  adminStoreAnalytics,
};
