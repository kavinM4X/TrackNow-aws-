/**
 * Shared bounded pagination parser for collection endpoints.
 * Clamps page >= 1 and limit within [1, maxLimit].
 */
function parsePagination(query = {}, { defaultLimit = 50, maxLimit = 100, fallbackLimit = 200 } = {}) {
  const hasExplicit = query.page !== undefined || query.limit !== undefined;
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const rawLimit = parseInt(query.limit, 10);
  const limit = hasExplicit
    ? Math.min(Math.max(1, Number.isFinite(rawLimit) && rawLimit > 0 ? rawLimit : defaultLimit), maxLimit)
    : fallbackLimit;
  const skip = hasExplicit ? (page - 1) * limit : 0;

  return { hasExplicit, page, limit, skip };
}

function setPaginationHeaders(res, { total, page, limit }) {
  res.setHeader('X-Total-Count', String(total));
  res.setHeader('X-Page', String(page));
  res.setHeader('X-Limit', String(limit));
  res.setHeader('X-Total-Pages', String(Math.max(1, Math.ceil(total / limit))));
}

module.exports = { parsePagination, setPaginationHeaders };
