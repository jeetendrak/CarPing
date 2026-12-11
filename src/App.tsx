import React from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './contexts/AuthContext.tsx';
import { FeatureFlagsProvider } from './contexts/FeatureFlagsContext.tsx';
import { NotificationProvider } from './contexts/NotificationContext.tsx';
import { NotificationPopupHost } from './components/NotificationCenter.tsx';
import { LanguageProvider } from './contexts/LanguageContext.tsx';
import { HomePage } from './pages/public/HomePage.tsx';
import {
  HowItWorksPage,
  FeaturesPage,
  UseCasesPage,
  PricingPage,
  FaqPage,
  ContactPage,
  LegalPage,
} from './pages/public/MarketingPages.tsx';
import { OrderPage, PaymentStatusPage } from './pages/public/OrderPage.tsx';
import { LoginPage, RegisterPage } from './pages/public/AuthPages.tsx';
import { ScanPage } from './pages/scan/ScanPage.tsx';
import { ConversationPage } from './pages/scan/ConversationPage.tsx';
import { ActivateTagPage } from './pages/activation/ActivateTagPage.tsx';
import { OverviewPage } from './pages/dashboard/OverviewPage.tsx';
import { VehiclesPage } from './pages/dashboard/VehiclesPage.tsx';
import { TagsPage } from './pages/dashboard/TagsPage.tsx';
import { AlertsPage, MessagesPage } from './pages/dashboard/AlertsAndMessagesPage.tsx';
import {
  FamilyPage,
  EmergencyContactsPage,
  DocumentsPage,
  OrdersPage,
  SettingsPage,
} from './pages/dashboard/FamilyAndExtrasPages.tsx';
import { OrganizationDashboardPage } from './pages/organization/OrganizationDashboardPage.tsx';
import { AdminPortalPage } from './pages/admin/AdminPortalPage.tsx';

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { firebaseUser, loading } = useAuth();
  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F5F7FA] text-sm font-semibold text-[#0B1D33]">
        Loading CarPing...
      </div>
    );
  }
  if (!firebaseUser) {
    return <Navigate to="/login" replace />;
  }
  return <>{children}</>;
}

function AppRoutes() {
  const location = useLocation();

  return (
    <>
      <NotificationPopupHost />
                  <Routes key={location.pathname}>
                    {/* Public Marketing & Commerce */}
                    <Route path="/" element={<HomePage />} />
                    <Route path="/how-it-works" element={<HowItWorksPage />} />
                    <Route path="/features" element={<FeaturesPage />} />
                    <Route path="/use-cases" element={<UseCasesPage />} />
                    <Route path="/pricing" element={<PricingPage />} />
                    <Route path="/order" element={<OrderPage />} />
                    <Route path="/faq" element={<FaqPage />} />
                    <Route path="/contact" element={<ContactPage />} />
                    <Route path="/contact-us" element={<ContactPage />} />
                    <Route path="/privacy-policy" element={<LegalPage type="privacy" />} />
                    <Route path="/terms" element={<LegalPage type="terms" />} />
                    <Route path="/terms-and-conditions" element={<LegalPage type="terms" />} />
                    <Route path="/refunds" element={<LegalPage type="refunds" />} />
                    <Route path="/refund-policy" element={<LegalPage type="refunds" />} />
                    <Route path="/refunds-and-cancellations" element={<LegalPage type="refunds" />} />
                    <Route path="/login" element={<LoginPage />} />
                    <Route path="/register" element={<RegisterPage />} />
                    <Route path="/payment/success" element={<PaymentStatusPage status="success" />} />
                    <Route path="/payment/failed" element={<PaymentStatusPage status="failed" />} />
      
                    {/* Anonymous Visitor Scan & Two-Way Messaging */}
                    <Route path="/scan/:publicToken" element={<ScanPage />} />
                    <Route path="/conversation/:secureToken" element={<ConversationPage />} />
      
                    {/* Physical Sticker PIN Activation */}
                    <Route path="/activate-tag" element={<ActivateTagPage />} />
      
                    {/* Vehicle Owner Dashboard */}
                    <Route path="/dashboard" element={<ProtectedRoute><OverviewPage /></ProtectedRoute>} />
                    <Route path="/dashboard/vehicles" element={<ProtectedRoute><VehiclesPage /></ProtectedRoute>} />
                    <Route path="/dashboard/vehicles/:vehicleId" element={<ProtectedRoute><VehiclesPage /></ProtectedRoute>} />
                    <Route path="/dashboard/family" element={<ProtectedRoute><FamilyPage /></ProtectedRoute>} />
                    <Route path="/dashboard/tags" element={<ProtectedRoute><TagsPage /></ProtectedRoute>} />
                    <Route path="/dashboard/alerts" element={<ProtectedRoute><AlertsPage /></ProtectedRoute>} />
                    <Route path="/dashboard/messages" element={<ProtectedRoute><MessagesPage /></ProtectedRoute>} />
                    <Route path="/dashboard/emergency" element={<ProtectedRoute><EmergencyContactsPage /></ProtectedRoute>} />
                    <Route path="/dashboard/documents" element={<ProtectedRoute><DocumentsPage /></ProtectedRoute>} />
                    <Route path="/dashboard/orders" element={<ProtectedRoute><OrdersPage /></ProtectedRoute>} />
                    <Route path="/dashboard/settings" element={<ProtectedRoute><SettingsPage /></ProtectedRoute>} />
      
                    {/* Organization & Security Guard Portal */}
                    <Route path="/organization/*" element={<ProtectedRoute><OrganizationDashboardPage /></ProtectedRoute>} />
      
                    {/* Super Admin Portal */}
                    <Route path="/admin/*" element={<ProtectedRoute><AdminPortalPage /></ProtectedRoute>} />
      
                    <Route path="*" element={<Navigate to="/" replace />} />
                  </Routes>
      
    </>
  );
}

export default function App() {
  return (
    <LanguageProvider>
      <AuthProvider>
        <FeatureFlagsProvider>
          <NotificationProvider>
            <BrowserRouter>
              <AppRoutes />
            </BrowserRouter>
          </NotificationProvider>
        </FeatureFlagsProvider>
      </AuthProvider>
    </LanguageProvider>
  );
}
