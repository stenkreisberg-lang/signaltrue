// Some historical scores are reachable through several different routers.
// Register before every analytics/export router, including the admin aliases.
// This changes publication only. Do not edit history, scheduled HR delivery,
// account management, integration callbacks or authenticated internal jobs.
const retired = [
  '/api/bdi',
  '/api/teams/:teamId/energy-expanded',
  '/api/indices',
  '/api/capacity/team',
  '/api/manager-overload',
  '/api/export/metrics-csv',
  '/api/export/drift-csv',
  '/api/admin-export/teams/export',
  '/api/dashboard/:teamId',
  '/api/benchmarks/team',
  '/api/benchmarks/org',
  '/api/benchmarks/industry/bdi',
  '/api/narrative/weekly',
  '/api/forecast',
  '/api/focus/team',
  '/api/focus/org',
  '/api/leader/dashboard',
  '/api/resilience',
  '/api/team-state',
  '/api/insights/team',
  '/api/engagement-strain',
  '/api/signals/team/:teamId/families',
  '/api/signals/org/:orgId/families',
  '/api/signals/org/:orgId/weekly-digest',
  '/api/loop-closing',
  '/api/reports/send-weekly-email',
];

export function retireScoreRoutes(app, authenticate) {
  function unavailable(_req, res) {
    res.set('Cache-Control', 'private, no-store');
    return res.status(410).json({
      available: false,
      code: 'RETIRED_MEASURE',
      methodology: '/methodology',
    });
  }
  app.use(retired, authenticate, unavailable);
  // Express decodes route parameters after matching. Check the decoded name
  // as well, so alternate encodings cannot revive a retired benchmark.
  app.get('/api/benchmarks/industry/:metric', (req, res, next) => {
    if (req.params.metric.toLowerCase() !== 'bdi') return next();
    return authenticate(req, res, () => unavailable(req, res));
  });
  app.post('/api/benchmarks/industry/compare', (req, res, next) => {
    if (!Object.keys(req.body?.metrics || {}).some((key) => key.toLowerCase() === 'bdi'))
      return next();
    return authenticate(req, res, () => unavailable(req, res));
  });
}
