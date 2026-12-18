const express = require('express');
const ctrl = require('../controllers/storeController');
const { requireAuth, requireAdmin, requireInternalKey } = require('../../../shared/auth');
const { validateBody } = require('../../../shared/validate');

const router = express.Router();

// Storefront catalog
router.get('/store/products', ctrl.listProducts);
router.get('/store/products/:id', ctrl.getProduct);
router.post('/store/check-stock', ctrl.checkStock);

// Payment Gateway endpoints (authenticated)
router.get('/payments/config', ctrl.paymentConfig);
router.post('/payments/create-intent', requireAuth, validateBody(ctrl.createIntentSchema), ctrl.createPaymentIntent);
router.post('/payments/confirm', requireAuth, validateBody(ctrl.confirmPaymentSchema), ctrl.confirmPayment);

// Orders
router.get('/orders/me', requireAuth, ctrl.myOrders);
router.get('/orders/:id', requireAuth, ctrl.getOrder);

// Reviews (DB-persisted)
router.get('/reviews', ctrl.listReviews);
router.post('/reviews', requireAuth, validateBody(ctrl.reviewSchema), ctrl.createReview);

// Backward-compatible legacy routes
router.get('/products', ctrl.legacyListProducts);
router.post('/check-stock', ctrl.checkStock);
router.post('/manual-checkout', requireAuth, ctrl.legacyManualCheckout);

// Admin Store & Inventory routes
router.post('/admin/products', requireAdmin, validateBody(ctrl.createProductSchema), ctrl.adminCreateProduct);
router.patch('/admin/products/:id/stock', requireAdmin, validateBody(ctrl.restockSchema), ctrl.adminRestockProduct);
router.get('/admin/inventory/alerts', requireAdmin, ctrl.adminInventoryAlerts);
router.post('/admin/inventory/alerts/:id/resolve', requireAdmin, ctrl.adminResolveAlert);
router.get('/admin/orders', requireAdmin, ctrl.adminListOrders);
router.get('/admin/analytics', requireAdmin, ctrl.adminStoreAnalytics);

// Internal routes for sibling microservices
router.get('/internal/products', requireInternalKey, ctrl.internalProducts);
router.post('/internal/payments/create-intent', requireInternalKey, ctrl.internalCreatePaymentIntent);

module.exports = router;
