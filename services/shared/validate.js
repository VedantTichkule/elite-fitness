const { ValidationError } = require('./errors');

function formatZodIssues(issues) {
  return issues.map((issue) => ({
    field: issue.path.join('.') || 'body',
    message: issue.message,
  }));
}

function validateBody(schema) {
  return (req, _res, next) => {
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return next(new ValidationError('Invalid request payload', formatZodIssues(parsed.error.issues)));
    }
    req.body = parsed.data;
    return next();
  };
}

function validateQuery(schema) {
  return (req, _res, next) => {
    const parsed = schema.safeParse(req.query);
    if (!parsed.success) {
      return next(new ValidationError('Invalid query parameters', formatZodIssues(parsed.error.issues)));
    }
    req.query = parsed.data;
    return next();
  };
}

module.exports = { validateBody, validateQuery };
