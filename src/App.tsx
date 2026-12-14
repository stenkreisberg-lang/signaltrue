import { Toaster } from './components/ui/toaster';
import { Toaster as Sonner } from './components/ui/sonner';
import { TooltipProvider } from './components/ui/tooltip';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { lazy, ReactNode, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { SubscriptionProvider } from './contexts/SubscriptionContext';
import ErrorBoundary from './components/ErrorBoundary';
import AnalyticsPageTracker from './components/AnalyticsPageTracker';
import ProtectedRoute from './components/ProtectedRoute';
import Index from './pages/Index';

const Product = lazy(() => import('./pages/Product'));
const Pricing = lazy(() => import('./pages/Pricing'));
const HowItWorksPage = lazy(() => import('./pages/HowItWorksPage'));
const About = lazy(() => import('./pages/About'));
const Trust = lazy(() => import('./pages/Trust'));
const AustraliaPsychosocialRisk = lazy(() => import('./pages/AustraliaPsychosocialRisk'));
const AustraliaPilot = lazy(() => import('./pages/AustraliaPilot'));
const AustraliaConsultants = lazy(() => import('./pages/AustraliaConsultants'));
const AustraliaMonitoringGapAudit = lazy(() => import('./pages/AustraliaMonitoringGapAudit'));
const AustraliaInformationPage = lazy(() => import('./pages/AustraliaInformationPage'));
const AustraliaStandardsAssurance = lazy(() => import('./pages/AustraliaStandardsAssurance'));
const AustraliaSearchGuide = lazy(() => import('./pages/AustraliaSearchGuide'));
const StandardsMethodology = lazy(() => import('./pages/StandardsMethodology'));
const PrivacyPolicy = lazy(() => import('./pages/PrivacyPolicy'));
const Terms = lazy(() => import('./pages/Terms'));
const Login = lazy(() => import('./pages/Login'));
const Register = lazy(() => import('./pages/Register'));
const AcceptInvitation = lazy(() => import('./pages/AcceptInvitation'));
const DashboardRouter = lazy(() => import('./pages/DashboardRouter'));
const Overview = lazy(() => import('./pages/app/Overview'));
const ExecutiveSummary = lazy(() => import('./pages/app/ExecutiveSummary'));
const MonthlyArchive = lazy(() => import('./pages/app/MonthlyArchive'));
const LatestBrief = lazy(() => import('./pages/app/LatestBrief'));
const WorkDesign = lazy(() => import('./pages/app/WorkDesign'));
const Methodology = lazy(() => import('./pages/app/Methodology'));
const WeeklyBriefEntry = lazy(() => import('./pages/app/WorkPatternBrief28'));
const ManagerReportingAdmin = lazy(() => import('./pages/app/ManagerReportingAdmin'));
const ManagerInvitation = lazy(() => import('./pages/app/ManagerInvitation'));
const ManagerTeamDashboard = lazy(() => import('./pages/app/ManagerTeamDashboard'));
const Insights = lazy(() => import('./pages/app/Insights'));
const Signals = lazy(() => import('./pages/app/Signals'));
const ActiveMonitoring = lazy(() => import('./pages/app/ActiveMonitoring'));
const Actions = lazy(() => import('./pages/app/Actions'));
const Privacy = lazy(() => import('./pages/app/Privacy'));
const SignalCoverage = lazy(() => import('./pages/app/SignalCoverage'));
const Employees = lazy(() => import('./pages/app/Employees'));
const WorkNetwork = lazy(() => import('./pages/app/WorkNetwork'));
const SiteAnalytics = lazy(() => import('./pages/app/SiteAnalytics'));
const SelfCheck = lazy(() => import('./pages/SelfCheck'));
const NotFound = lazy(() => import('./pages/NotFound'));
const CeoSummary = lazy(() => import('./pages/CeoSummary'));
const SuperadminDashboard = lazy(() => import('./pages/SuperadminDashboard'));
const ForgotPassword = lazy(() => import('./pages/ForgotPassword'));
const TeamAnalyticsPage = lazy(() => import('./pages/TeamAnalyticsPage'));
const AdminOnboarding = lazy(() => import('./pages/AdminOnboarding'));
const IntegrationsPage = lazy(() => import('./pages/IntegrationsPage'));
const Blog = lazy(() => import('./pages/Blog'));
const Contact = lazy(() => import('./pages/Contact'));
const DriftDiagnostic = lazy(() => import('./pages/DriftDiagnostic'));
const DriftReport = lazy(() => import('./pages/DriftReport'));
const EhrsSummit2026 = lazy(() => import('./pages/EhrsSummit2026'));
const EngagementStrainTeamDetail = lazy(() => import('./pages/app/EngagementStrainTeamDetail'));
const ChatWidget = lazy(() => import('./components/ChatWidget'));
const SeoLanding = lazy(() => import('./pages/SeoLanding'));
const SampleReport = lazy(() => import('./pages/SampleReport'));
const ServiceProcess = lazy(() => import('./pages/ServiceProcess'));
const PsychosocialRiskVisibilityReview = lazy(
  () => import('./pages/PsychosocialRiskVisibilityReview')
);
const ControlEvidenceAssessment = lazy(() => import('./pages/ControlEvidenceAssessment'));
const DidControlWork = lazy(() => import('./pages/DidControlWork'));
const ControlLibrary = lazy(() => import('./pages/ControlLibrary'));
const ControlLibraryDetail = lazy(() => import('./pages/ControlLibraryDetail'));
const JurisdictionRiskLanding = lazy(() => import('./pages/JurisdictionRiskLanding'));

// Control-verification module (H&S / psychosocial risk).
const ControlReviews = lazy(() => import('./pages/app/controlReview/ControlReviews'));
const ControlReviewFindings = lazy(() => import('./pages/app/controlReview/ControlReviewFindings'));
const ControlReviewDetail = lazy(() => import('./pages/app/controlReview/ControlReviewDetail'));
const NewControlReview = lazy(() => import('./pages/app/controlReview/NewControlReview'));
const TrustPack = lazy(() => import('./pages/app/controlReview/TrustPack'));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 2,
      staleTime: 5 * 60 * 1000, // 5 minutes
      refetchOnWindowFocus: false,
    },
  },
});

const withAuthentication = (page: ReactNode) => <ProtectedRoute>{page}</ProtectedRoute>;
const HR_REPORT_ROLES = [
  'master_admin',
  'admin',
  'hr_admin',
  'org_admin',
  'executive',
  'compliance',
];
const PRIVATE_REPORT_ROLES = ['master_admin', 'admin', 'hr_admin'];
const SUPERADMIN_ROLES = ['master_admin'];
const withHrAccess = (page: ReactNode) => (
  <ProtectedRoute allowedRoles={HR_REPORT_ROLES}>{page}</ProtectedRoute>
);

function PublicChat() {
  const { pathname } = useLocation();
  const privatePaths = [
    '/work-design-example',
    '/methodology',
    '/app',
    '/dashboard',
    '/superadmin',
    '/admin',
    '/integrations',
    '/ceo-summary',
  ];
  if (privatePaths.some((path) => pathname === path || pathname.startsWith(path + '/'))) {
    return null;
  }
  return <ChatWidget />;
}

const App = () => (
  <ErrorBoundary>
    <QueryClientProvider client={queryClient}>
      <SubscriptionProvider>
        <TooltipProvider>
          <Toaster />
          <Sonner />
          <BrowserRouter>
            <AnalyticsPageTracker />
            <Suspense
              fallback={
                <div
                  className="flex min-h-screen items-center justify-center bg-[#F8FAFC]"
                  role="status"
                  aria-live="polite"
                >
                  <div className="rounded-container border border-[#E2E8F0] bg-white px-6 py-4 text-caption font-semibold text-[#475569] shadow-sm">
                    Loading SignalTrue…
                  </div>
                </div>
              }
            >
              <Routes>
                <Route path="/" element={<Index />} />
                <Route path="/product" element={<Product />} />
                <Route path="/pricing" element={<Pricing />} />
                <Route path="/how-it-works" element={<HowItWorksPage />} />
                <Route path="/about" element={<About />} />
                <Route path="/trust" element={<Trust />} />
                <Route path="/au" element={<AustraliaPsychosocialRisk />} />
                <Route path="/au/8-week-pilot" element={<AustraliaPilot />} />
                <Route path="/au/consultants" element={<AustraliaConsultants />} />
                <Route path="/au/monitoring-gap-audit" element={<AustraliaMonitoringGapAudit />} />
                <Route path="/au/standards-assurance" element={<AustraliaStandardsAssurance />} />
                {[
                  '/au/psychosocial-control-effectiveness',
                  '/au/review-psychosocial-controls',
                  '/au/continuous-psychosocial-risk-monitoring',
                  '/au/psychosocial-risk-assessment-beyond-surveys',
                ].map((path) => (
                  <Route key={path} path={path} element={<AustraliaSearchGuide />} />
                ))}
                <Route path="/standards" element={<StandardsMethodology />} />
                {[
                  '/au/psychosocial-risk-monitoring',
                  '/au/privacy',
                  '/au/worker-transparency',
                  '/au/security',
                  '/au/data-residency',
                  '/au/trust',
                  '/au/ai-governance',
                ].map((path) => (
                  <Route key={path} path={path} element={<AustraliaInformationPage />} />
                ))}
                <Route
                  path="/australia-psychosocial-risk"
                  element={<Navigate to="/au" replace />}
                />
                <Route
                  path="/psychosocial-risk-australia"
                  element={<Navigate to="/au" replace />}
                />
                <Route path="/login" element={<Login />} />
                <Route path="/forgot-password" element={<ForgotPassword />} />
                <Route path="/register" element={<Register />} />
                <Route path="/onboarding" element={<AcceptInvitation />} />
                <Route
                  path="/dashboard"
                  element={
                    <ProtectedRoute>
                      <DashboardRouter />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/app"
                  element={withAuthentication(<Navigate to="/app/overview" replace />)}
                />
                <Route
                  path="/app/overview"
                  element={
                    <ProtectedRoute allowedRoles={HR_REPORT_ROLES}>
                      <WeeklyBriefEntry Legacy={Overview} overview />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/app/latest-brief"
                  element={
                    <ProtectedRoute allowedRoles={PRIVATE_REPORT_ROLES}>
                      <WeeklyBriefEntry Legacy={LatestBrief} />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/app/admin/manager-reporting"
                  element={
                    <ProtectedRoute
                      allowedRoles={['master_admin', 'admin', 'hr_admin', 'org_admin']}
                    >
                      <ManagerReportingAdmin />
                    </ProtectedRoute>
                  }
                />
                <Route path="/methodology" element={<Methodology />} />
                <Route path="/work-design-example" element={<WorkDesign demo />} />
                <Route path="/app/work-design" element={withAuthentication(<WorkDesign />)} />
                <Route
                  path="/app/work-design/validation"
                  element={withAuthentication(<WorkDesign staff />)}
                />
                <Route path="/app/manager" element={withAuthentication(<ManagerTeamDashboard />)} />
                <Route path="/app/manager/invite" element={<ManagerInvitation />} />
                <Route path="/app/insights" element={withHrAccess(<Insights />)} />
                <Route path="/app/insights/:teamId" element={withHrAccess(<Insights />)} />
                <Route path="/app/signals" element={withHrAccess(<Signals />)} />
                <Route path="/app/signals/:signalId" element={withHrAccess(<Signals />)} />
                <Route path="/app/active-monitoring" element={withHrAccess(<ActiveMonitoring />)} />
                <Route
                  path="/app/risk-feed"
                  element={withHrAccess(<Navigate to="/app/active-monitoring" replace />)}
                />
                <Route path="/app/actions" element={withHrAccess(<Actions />)} />
                <Route
                  path="/app/manager-coaching"
                  element={withHrAccess(<Navigate to="/app/overview" replace />)}
                />
                <Route path="/app/control-reviews" element={withHrAccess(<ControlReviews />)} />
                <Route
                  path="/app/control-reviews/new"
                  element={withHrAccess(<NewControlReview />)}
                />
                <Route
                  path="/app/control-reviews/findings"
                  element={withHrAccess(<ControlReviewFindings />)}
                />
                <Route
                  path="/app/control-reviews/:caseId"
                  element={withHrAccess(<ControlReviewDetail />)}
                />
                <Route path="/app/trust-pack" element={withHrAccess(<TrustPack />)} />
                <Route
                  path="/app/executive-summary"
                  element={
                    <ProtectedRoute allowedRoles={[...PRIVATE_REPORT_ROLES, 'executive']}>
                      <ExecutiveSummary />
                    </ProtectedRoute>
                  }
                />
                <Route path="/app/privacy" element={withHrAccess(<Privacy />)} />
                <Route path="/app/signal-coverage" element={withHrAccess(<SignalCoverage />)} />
                <Route path="/app/employees" element={withHrAccess(<Employees />)} />
                <Route path="/app/work-network" element={withHrAccess(<WorkNetwork />)} />
                <Route
                  path="/app/methodology"
                  element={withHrAccess(<Navigate to="/app/overview" replace />)}
                />
                <Route
                  path="/app/validation"
                  element={withHrAccess(<Navigate to="/app/overview" replace />)}
                />
                <Route path="/app/site-analytics" element={withHrAccess(<SiteAnalytics />)} />
                <Route
                  path="/app/monthly-report"
                  element={
                    <ProtectedRoute allowedRoles={PRIVATE_REPORT_ROLES}>
                      <MonthlyArchive />
                    </ProtectedRoute>
                  }
                />
                <Route path="/ceo-summary/:token" element={<CeoSummary />} />
                <Route
                  path="/superadmin"
                  element={
                    <ProtectedRoute allowedRoles={SUPERADMIN_ROLES}>
                      <SuperadminDashboard />
                    </ProtectedRoute>
                  }
                />
                <Route path="/team-analytics" element={withAuthentication(<TeamAnalyticsPage />)} />
                <Route
                  path="/app/team-analytics"
                  element={withAuthentication(<Navigate to="/dashboard" replace />)}
                />
                <Route path="/admin/onboarding" element={withAuthentication(<AdminOnboarding />)} />
                <Route path="/self-check" element={<SelfCheck />} />
                <Route path="/integrations" element={withAuthentication(<IntegrationsPage />)} />
                <Route
                  path="/integrations/callback"
                  element={withAuthentication(<IntegrationsPage />)}
                />
                <Route
                  path="/settings"
                  element={withAuthentication(<Navigate to="/integrations" replace />)}
                />
                <Route
                  path="/notifications"
                  element={withAuthentication(<Navigate to="/dashboard" replace />)}
                />
                <Route path="/blog" element={<Blog />} />
                <Route path="/blog/:slug" element={<Blog />} />
                <Route path="/contact" element={<Contact />} />
                <Route path="/demo" element={<Navigate to="/contact?intent=demo" replace />} />
                <Route
                  path="/control-evidence-assessment"
                  element={<ControlEvidenceAssessment />}
                />
                <Route path="/did-the-control-work" element={<DidControlWork />} />
                <Route path="/controls" element={<ControlLibrary />} />
                <Route
                  path="/controls/:hazardSlug/:controlSlug"
                  element={<ControlLibraryDetail />}
                />
                <Route
                  path="/norway/psychosocial-work-environment"
                  element={<JurisdictionRiskLanding />}
                />
                <Route path="/uk/work-related-stress" element={<JurisdictionRiskLanding />} />
                <Route path="/germany/psychische-belastung" element={<JurisdictionRiskLanding />} />
                <Route
                  path="/netherlands/psychosociale-arbeidsbelasting"
                  element={<JurisdictionRiskLanding />}
                />
                <Route path="/sample-report" element={<SampleReport />} />
                <Route
                  path="/psychosocial-risk-visibility-review"
                  element={<PsychosocialRiskVisibilityReview />}
                />
                <Route path="/client-success" element={<ServiceProcess />} />
                <Route
                  path="/burnout-early-warning-system"
                  element={<Navigate to="/au/psychosocial-risk-monitoring" replace />}
                />
                <Route path="/employee-engagement-leading-indicators" element={<SeoLanding />} />
                <Route path="/solutions" element={<SeoLanding />} />
                <Route path="/resources" element={<SeoLanding />} />
                <Route path="/signals/:signalSlug" element={<SeoLanding />} />
                <Route path="/privacy" element={<PrivacyPolicy />} />
                <Route path="/privacy-policy" element={<Navigate to="/privacy" replace />} />
                <Route path="/terms" element={<Terms />} />
                <Route path="/ai-info-page" element={<Navigate to="/au/ai-governance" replace />} />
                <Route path="/drift-diagnostic" element={<DriftDiagnostic />} />
                <Route path="/drift-report/:sessionId" element={<DriftReport />} />
                <Route path="/ehrs-summit-2026" element={<EhrsSummit2026 />} />
                <Route
                  path="/app/engagement-strain"
                  element={withAuthentication(<EngagementStrainTeamDetail />)}
                />
                <Route
                  path="/app/engagement-strain/:teamId"
                  element={withAuthentication(<EngagementStrainTeamDetail />)}
                />
                <Route path="*" element={<NotFound />} />
              </Routes>
              <PublicChat />
            </Suspense>
          </BrowserRouter>
        </TooltipProvider>
      </SubscriptionProvider>
    </QueryClientProvider>
  </ErrorBoundary>
);

export default App;
