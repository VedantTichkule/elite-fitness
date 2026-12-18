class AppError extends Error {
  constructor(statusCode, code, message, details = null) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    this.isOperational = true;
  }
}

class ValidationError extends AppError {
  constructor(message = 'Validation failed', details = null) {
    super(400, 'VALIDATION_ERROR', message, details);
  }
}

class UnauthorizedError extends AppError {
  constructor(message = 'Authentication required') {
    super(401, 'UNAUTHORIZED', message);
  }
}

class ForbiddenError extends AppError {
  constructor(message = 'Insufficient permissions') {
    super(403, 'FORBIDDEN', message);
  }
}

class NotFoundError extends AppError {
  constructor(message = 'Resource not found') {
    super(404, 'NOT_FOUND', message);
  }
}

class ConflictError extends AppError {
  constructor(message = 'Resource conflict') {
    super(409, 'CONFLICT', message);
  }
}

class ServiceUnavailableError extends AppError {
  constructor(message = 'Upstream service unavailable', details = null) {
    super(503, 'SERVICE_UNAVAILABLE', message, details);
  }
}

const asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

function notFoundHandler(req, res) {
  res.status(404).json({
    success: false,
    error: {
      code: 'ROUTE_NOT_FOUND',
      message: `Cannot ${req.method} ${req.originalUrl}`,
    },
    requestId: req.requestId || null,
  });
}

function createErrorHandler(logger) {
  return (err, req, res, _next) => {
    const statusCode = err.statusCode || 500;
    const code = err.code || 'INTERNAL_SERVER_ERROR';
    const message = err.isOperational ? err.message : 'An unexpected internal error occurred';

    if (statusCode >= 500) {
      logger.error(err.message || 'Unhandled error', {
        requestId: req.requestId || null,
        code,
        stack: process.env.NODE_ENV === 'production' ? undefined : err.stack,
      });
    }

    res.status(statusCode).json({
      success: false,
      error: {
        code,
        message,
        ...(err.details ? { details: err.details } : {}),
      },
      requestId: req.requestId || null,
    });
  };
}

module.exports = {
  AppError,
  ValidationError,
  UnauthorizedError,
  ForbiddenError,
  NotFoundError,
  ConflictError,
  ServiceUnavailableError,
  asyncHandler,
  notFoundHandler,
  createErrorHandler,
};
