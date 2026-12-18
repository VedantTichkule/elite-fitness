const { createDbPool, withTransaction } = require('../../../shared/db');
const { config } = require('../../../shared/config');

const pool = createDbPool(config.db.storeDb);

function normalizeProduct(row) {
  let targetGoals = row.target_goals;
  if (typeof targetGoals === 'string') {
    try { targetGoals = JSON.parse(targetGoals); } catch { targetGoals = []; }
  }
  const qty = Number(row.quantity || 0);
  const threshold = Number(row.low_stock_threshold || 5);
  return {
    ...row,
    price: Number(row.price),
    quantity: qty,
    stock: qty,
    low_stock_threshold: threshold,
    stockStatus: qty <= 0 ? 'Out of Stock' : qty <= threshold ? 'Low Stock' : 'In Stock',
    target_goals: targetGoals || [],
  };
}

async function listProducts({ category, search, inStockOnly, sort = 'id_asc', page = 1, limit = 50 }) {
  const conditions = [];
  const params = [];

  if (category && category !== 'all') {
    conditions.push('LOWER(category) = LOWER(?)');
    params.push(category);
  }
  if (search) {
    conditions.push('(name LIKE ? OR description LIKE ? OR tags LIKE ? OR category LIKE ?)');
    const like = `%${search}%`;
    params.push(like, like, like, like);
  }
  if (inStockOnly) {
    conditions.push('quantity > 0');
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const sortMap = {
    price_asc: 'price ASC',
    price_desc: 'price DESC',
    name_asc: 'name ASC',
    newest: 'created_at DESC',
    id_asc: 'id ASC',
  };
  const orderBy = sortMap[sort] || 'id ASC';
  const offset = (page - 1) * limit;

  const [[{ total }]] = await pool.query(`SELECT COUNT(*) AS total FROM store_products ${where}`, params);
  const [rows] = await pool.query(
    `SELECT * FROM store_products ${where} ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
    [...params, limit, offset]
  );

  return {
    products: rows.map(normalizeProduct),
    pagination: { page, limit, total: Number(total), totalPages: Math.ceil(total / limit) || 1 },
  };
}

async function getProductById(id) {
  const [rows] = await pool.query('SELECT * FROM store_products WHERE id = ? LIMIT 1', [id]);
  return rows[0] ? normalizeProduct(rows[0]) : null;
}

async function getRelatedProducts(productId, limit = 4) {
  const product = await getProductById(productId);
  if (!product) return [];
  const [rows] = await pool.query(
    `SELECT * FROM store_products
     WHERE id <> ? AND quantity > 0
     ORDER BY (category = ?) DESC, quantity DESC
     LIMIT ?`,
    [productId, product.category, limit]
  );
  return rows.map(normalizeProduct);
}

async function checkStock(items) {
  const results = [];
  for (const item of items) {
    const [rows] = await pool.query(
      'SELECT id, name, quantity, price FROM store_products WHERE id = ? OR name = ? LIMIT 1',
      [item.product_id || 0, item.product_name || '']
    );
    const product = rows[0];
    results.push({
      product_id: product ? product.id : null,
      product_name: product ? product.name : item.product_name,
      requested: Number(item.quantity || 1),
      available: product ? Number(product.quantity) : 0,
      unit_price: product ? Number(product.price) : 0,
    });
  }
  return results;
}

async function findPaymentByIdempotency(idempotencyKey) {
  const [rows] = await pool.query(
    'SELECT * FROM payment_transactions WHERE idempotency_key = ? LIMIT 1',
    [idempotencyKey]
  );
  return rows[0] || null;
}

async function findPaymentByIntentId(intentId) {
  const [rows] = await pool.query(
    'SELECT * FROM payment_transactions WHERE gateway_intent_id = ? LIMIT 1',
    [intentId]
  );
  return rows[0] || null;
}

async function createPendingOrderAndIntent({
  userId,
  email,
  address,
  items,
  gateway,
  gatewayIntentId,
  idempotencyKey,
  signatureHash,
  metadataJson,
}) {
  return withTransaction(pool, async (conn) => {
    const resolvedItems = [];
    let totalPrice = 0;

    for (const reqItem of items) {
      const [rows] = await conn.query(
        'SELECT id, name, price, quantity FROM store_products WHERE id = ? OR name = ? LIMIT 1 FOR UPDATE',
        [reqItem.product_id || 0, reqItem.product_name || '']
      );
      if (!rows[0]) {
        const err = new Error(`Product not found: ${reqItem.product_name || reqItem.product_id}`);
        err.statusCode = 404;
        err.code = 'PRODUCT_NOT_FOUND';
        throw err;
      }
      const p = rows[0];
      const qty = Number(reqItem.quantity || 1);
      if (p.quantity < qty) {
        const err = new Error(`${p.name} has insufficient stock (available: ${p.quantity}, requested: ${qty})`);
        err.statusCode = 400;
        err.code = 'INSUFFICIENT_STOCK';
        throw err;
      }
      const unitPrice = Number(p.price);
      totalPrice += unitPrice * qty;
      resolvedItems.push({
        product_id: p.id,
        product_name: p.name,
        price: unitPrice,
        quantity: qty,
      });
    }

    totalPrice = Number(totalPrice.toFixed(2));

    const [orderRes] = await conn.query(
      `INSERT INTO manual_orders (user_id, email, address, transaction_id, total_price, payment_method, payment_status, payment_intent_id, currency)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, 'INR')`,
      [userId || null, email, address, gatewayIntentId, totalPrice, gateway, gatewayIntentId]
    );
    const orderId = orderRes.insertId;

    for (const item of resolvedItems) {
      await conn.query(
        `INSERT INTO manual_order_items (order_id, product_id, product_name, price, quantity)
         VALUES (?, ?, ?, ?, ?)`,
        [orderId, item.product_id, item.product_name, item.price, item.quantity]
      );
    }

    await conn.query(
      `INSERT INTO payment_transactions (
         idempotency_key, reference_type, reference_id, user_id, user_email,
         gateway, gateway_intent_id, amount, currency, status, signature_hash, metadata_json
       ) VALUES (?, 'store_order', ?, ?, ?, ?, ?, ?, 'INR', 'intent_created', ?, ?)`,
      [
        idempotencyKey,
        orderId,
        userId || null,
        email,
        gateway,
        gatewayIntentId,
        totalPrice,
        signatureHash || null,
        JSON.stringify({ ...(metadataJson || {}), itemCount: resolvedItems.length }),
      ]
    );

    return { orderId, totalPrice, items: resolvedItems };
  });
}

async function recordStandalonePaymentIntent({
  idempotencyKey,
  referenceType,
  referenceId,
  userId,
  userEmail,
  gateway,
  gatewayIntentId,
  amount,
  currency = 'INR',
  signatureHash,
  metadataJson,
}) {
  await pool.query(
    `INSERT INTO payment_transactions (
       idempotency_key, reference_type, reference_id, user_id, user_email,
       gateway, gateway_intent_id, amount, currency, status, signature_hash, metadata_json
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'intent_created', ?, ?)`,
    [
      idempotencyKey,
      referenceType,
      referenceId,
      userId || null,
      userEmail,
      gateway,
      gatewayIntentId,
      Number(amount),
      currency,
      signatureHash || null,
      JSON.stringify(metadataJson || {}),
    ]
  );
}

async function finalizeOrderPayment(intentId, extraMeta = {}) {
  return withTransaction(pool, async (conn) => {
    const [txRows] = await conn.query(
      'SELECT * FROM payment_transactions WHERE gateway_intent_id = ? FOR UPDATE',
      [intentId]
    );
    const tx = txRows[0];
    if (!tx) return null;

    // Idempotent return if already succeeded
    if (tx.status === 'succeeded') {
      return { alreadyProcessed: true, transaction: tx };
    }

    if (tx.reference_type === 'store_order') {
      const [orderItems] = await conn.query(
        'SELECT * FROM manual_order_items WHERE order_id = ?',
        [tx.reference_id]
      );

      for (const item of orderItems) {
        const [prodRows] = await conn.query(
          'SELECT id, name, quantity, low_stock_threshold FROM store_products WHERE id = ? OR name = ? LIMIT 1 FOR UPDATE',
          [item.product_id || 0, item.product_name]
        );
        const prod = prodRows[0];
        if (!prod || prod.quantity < item.quantity) {
          const err = new Error(`${item.product_name} ran out of stock before payment confirmation`);
          err.statusCode = 409;
          err.code = 'STOCK_EXHAUSTED';
          throw err;
        }

        const newQty = prod.quantity - item.quantity;
        await conn.query('UPDATE store_products SET quantity = ? WHERE id = ?', [newQty, prod.id]);

        if (newQty <= prod.low_stock_threshold) {
          const severity = newQty <= 0 ? 'out_of_stock' : 'low_stock';
          const [openAlerts] = await conn.query(
            'SELECT id FROM inventory_alerts WHERE product_id = ? AND is_resolved = 0 LIMIT 1',
            [prod.id]
          );
          if (openAlerts.length === 0) {
            await conn.query(
              `INSERT INTO inventory_alerts (product_id, product_name, current_quantity, threshold, severity)
               VALUES (?, ?, ?, ?, ?)`,
              [prod.id, prod.name, newQty, prod.low_stock_threshold, severity]
            );
          } else {
            await conn.query(
              'UPDATE inventory_alerts SET current_quantity = ?, severity = ? WHERE id = ?',
              [newQty, severity, openAlerts[0].id]
            );
          }
        }
      }

      await conn.query(
        `UPDATE manual_orders SET payment_status = 'paid' WHERE id = ?`,
        [tx.reference_id]
      );
    }

    const mergedMeta = {
      ...(typeof tx.metadata_json === 'string' ? JSON.parse(tx.metadata_json || '{}') : tx.metadata_json || {}),
      ...extraMeta,
      confirmedAt: new Date().toISOString(),
    };

    await conn.query(
      `UPDATE payment_transactions SET status = 'succeeded', metadata_json = ? WHERE id = ?`,
      [JSON.stringify(mergedMeta), tx.id]
    );

    const [updatedTx] = await conn.query('SELECT * FROM payment_transactions WHERE id = ?', [tx.id]);
    return { alreadyProcessed: false, transaction: updatedTx[0] };
  });
}

async function markPaymentFailed(intentId, reason) {
  await withTransaction(pool, async (conn) => {
    const [txRows] = await conn.query(
      'SELECT * FROM payment_transactions WHERE gateway_intent_id = ? FOR UPDATE',
      [intentId]
    );
    const tx = txRows[0];
    if (!tx || tx.status === 'succeeded') return;
    await conn.query(`UPDATE payment_transactions SET status = 'failed' WHERE id = ?`, [tx.id]);
    if (tx.reference_type === 'store_order') {
      await conn.query(`UPDATE manual_orders SET payment_status = 'failed' WHERE id = ?`, [tx.reference_id]);
    }
    if (reason) {
      await conn.query(
        `UPDATE payment_transactions SET metadata_json = JSON_SET(COALESCE(metadata_json, '{}'), '$.failureReason', ?) WHERE id = ?`,
        [reason, tx.id]
      );
    }
  });
}

async function getOrdersForUser(user) {
  const [orders] = await pool.query(
    `SELECT * FROM manual_orders
     WHERE user_id = ? OR email = ?
     ORDER BY created_at DESC
     LIMIT 50`,
    [user.id, user.email]
  );

  for (const o of orders) {
    const [items] = await pool.query('SELECT * FROM manual_order_items WHERE order_id = ?', [o.id]);
    o.total_price = Number(o.total_price);
    o.items = items.map((i) => ({ ...i, price: Number(i.price) }));
  }
  return orders;
}

async function getOrderById(orderId) {
  const [orders] = await pool.query('SELECT * FROM manual_orders WHERE id = ? LIMIT 1', [orderId]);
  if (!orders[0]) return null;
  const order = orders[0];
  const [items] = await pool.query('SELECT * FROM manual_order_items WHERE order_id = ?', [orderId]);
  order.total_price = Number(order.total_price);
  order.items = items.map((i) => ({ ...i, price: Number(i.price) }));
  return order;
}

async function listReviews(limit = 20) {
  const [rows] = await pool.query(
    'SELECT id, user_id, author_name, product_id, rating, comment, created_at FROM reviews ORDER BY created_at DESC LIMIT ?',
    [limit]
  );
  return rows;
}

async function createReview({ userId, authorName, productId = null, rating, comment }) {
  const [result] = await pool.query(
    'INSERT INTO reviews (user_id, author_name, product_id, rating, comment) VALUES (?, ?, ?, ?, ?)',
    [userId, authorName, productId, rating, comment]
  );
  const [rows] = await pool.query('SELECT * FROM reviews WHERE id = ?', [result.insertId]);
  return rows[0];
}

async function createProduct(data) {
  const [result] = await pool.query(
    `INSERT INTO store_products (name, description, price, image_url, quantity, category, low_stock_threshold, target_goals, tags)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      data.name,
      data.description || '',
      data.price,
      data.image_url || './stock/dumbbels.png',
      data.quantity ?? 10,
      data.category,
      data.low_stock_threshold ?? 5,
      JSON.stringify(data.target_goals || []),
      data.tags || '',
    ]
  );
  return getProductById(result.insertId);
}

async function updateProductStock(productId, quantity) {
  return withTransaction(pool, async (conn) => {
    await conn.query('UPDATE store_products SET quantity = ? WHERE id = ?', [quantity, productId]);
    const [rows] = await conn.query('SELECT * FROM store_products WHERE id = ?', [productId]);
    if (!rows[0]) return null;
    const prod = rows[0];

    if (quantity > prod.low_stock_threshold) {
      await conn.query(
        'UPDATE inventory_alerts SET is_resolved = 1, resolved_at = NOW() WHERE product_id = ? AND is_resolved = 0',
        [productId]
      );
    } else {
      const severity = quantity <= 0 ? 'out_of_stock' : 'low_stock';
      const [open] = await conn.query(
        'SELECT id FROM inventory_alerts WHERE product_id = ? AND is_resolved = 0 LIMIT 1',
        [productId]
      );
      if (open.length === 0) {
        await conn.query(
          'INSERT INTO inventory_alerts (product_id, product_name, current_quantity, threshold, severity) VALUES (?, ?, ?, ?, ?)',
          [prod.id, prod.name, quantity, prod.low_stock_threshold, severity]
        );
      } else {
        await conn.query(
          'UPDATE inventory_alerts SET current_quantity = ?, severity = ? WHERE id = ?',
          [quantity, severity, open[0].id]
        );
      }
    }
    return normalizeProduct(prod);
  });
}

async function listInventoryAlerts(includeResolved = false) {
  const where = includeResolved ? '' : 'WHERE is_resolved = 0';
  const [rows] = await pool.query(`SELECT * FROM inventory_alerts ${where} ORDER BY created_at DESC`);
  return rows;
}

async function resolveAlert(alertId) {
  const [res] = await pool.query(
    'UPDATE inventory_alerts SET is_resolved = 1, resolved_at = NOW() WHERE id = ?',
    [alertId]
  );
  return res.affectedRows > 0;
}

async function listAllOrders(page = 1, limit = 20) {
  const offset = (page - 1) * limit;
  const [[{ total }]] = await pool.query('SELECT COUNT(*) AS total FROM manual_orders');
  const [orders] = await pool.query(
    'SELECT * FROM manual_orders ORDER BY created_at DESC LIMIT ? OFFSET ?',
    [limit, offset]
  );
  for (const o of orders) {
    const [items] = await pool.query('SELECT * FROM manual_order_items WHERE order_id = ?', [o.id]);
    o.total_price = Number(o.total_price);
    o.items = items.map((i) => ({ ...i, price: Number(i.price) }));
  }
  return { orders, pagination: { page, limit, total: Number(total) } };
}

async function getStoreAnalytics() {
  const [[orderStats]] = await pool.query(
    `SELECT COUNT(*) AS totalOrders,
            SUM(CASE WHEN payment_status = 'paid' THEN 1 ELSE 0 END) AS paidOrders,
            COALESCE(SUM(CASE WHEN payment_status = 'paid' THEN total_price ELSE 0 END), 0) AS totalRevenue
     FROM manual_orders`
  );
  const [[stockStats]] = await pool.query(
    `SELECT COUNT(*) AS totalProducts,
            SUM(CASE WHEN quantity <= 0 THEN 1 ELSE 0 END) AS outOfStockCount,
            SUM(CASE WHEN quantity > 0 AND quantity <= low_stock_threshold THEN 1 ELSE 0 END) AS lowStockCount
     FROM store_products`
  );
  const [topProducts] = await pool.query(
    `SELECT product_name, SUM(quantity) AS unitsSold, SUM(price * quantity) AS revenue
     FROM manual_order_items
     GROUP BY product_name
     ORDER BY unitsSold DESC
     LIMIT 5`
  );
  return {
    orders: {
      totalOrders: Number(orderStats.totalOrders || 0),
      paidOrders: Number(orderStats.paidOrders || 0),
      totalRevenue: Number(orderStats.totalRevenue || 0),
    },
    inventory: stockStats,
    topProducts: topProducts.map((p) => ({
      ...p,
      unitsSold: Number(p.unitsSold),
      revenue: Number(p.revenue),
    })),
  };
}

module.exports = {
  pool,
  listProducts,
  getProductById,
  getRelatedProducts,
  checkStock,
  findPaymentByIdempotency,
  findPaymentByIntentId,
  createPendingOrderAndIntent,
  recordStandalonePaymentIntent,
  finalizeOrderPayment,
  markPaymentFailed,
  getOrdersForUser,
  getOrderById,
  listReviews,
  createReview,
  createProduct,
  updateProductStock,
  listInventoryAlerts,
  resolveAlert,
  listAllOrders,
  getStoreAnalytics,
};
