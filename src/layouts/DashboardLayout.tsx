import React, { useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard,
  Car,
  Users,
  QrCode,
  KeyRound,
  Bell,
  MessageSquare,
  PhoneCall,
  FileText,
  ShoppingBag,
  Settings,
  Building2,
  ShieldCheck,
  LogOut,
  Menu,
  X,
  AlertCircle,
  RefreshCw,
  CreditCard,
  Sliders,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext.tsx';
import { useFeatureFlags } from '../contexts/FeatureFlagsContext.tsx';
import { useLanguage } from '../contexts/LanguageContext.tsx';
import { NotificationBellControl } from '../components/NotificationCenter.tsx';
import type { FeatureFlagKey } from '../types/index.ts';

interface NavItem {
  to: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  flag?: FeatureFlagKey;
}

interface NavGroup {
  group: string;
  items: NavItem[];
}

export function DashboardLayout({
  children,
  title,
  breadcrumb,
}: {
  children: React.ReactNode;
  title: string;
  breadcrumb?: string;
}) {
  const {
    firebaseUser,
    profile,
    isAdmin,
    isSuperAdmin,
    resendVerification,
    refreshUserSession,
    logout,
  } = useAuth();
  const { isEnabled } = useFeatureFlags();
  const { t } = useLanguage();
  const location = useLocation();
  const navigate = useNavigate();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [verificationMsg, setVerificationMsg] = useState('');

  const navGroups: NavGroup[] = useMemo(() => {
    const rawGroups: NavGroup[] = [
      {
        group: 'Core',
        items: [
          { to: '/dashboard', label: t.dashboard.overview, icon: LayoutDashboard },
        ],
      },
      {
        group: 'Garage & QR Tags',
        items: [
          { to: '/dashboard/vehicles', label: t.dashboard.vehicles, icon: Car },
          { to: '/dashboard/tags', label: t.dashboard.tags, icon: QrCode },
          {
            to: '/activate-tag',
            label: t.dashboard.activate,
            icon: KeyRound,
            flag: 'physicalStickerActivation',
          },
        ],
      },
      {
        group: 'Alerts & Communication',
        items: [
          { to: '/dashboard/alerts', label: t.dashboard.alerts, icon: Bell },
          {
            to: '/dashboard/messages',
            label: t.dashboard.messages,
            icon: MessageSquare,
            flag: 'anonymousChat',
          },
          {
            to: '/dashboard/emergency',
            label: t.dashboard.emergency,
            icon: PhoneCall,
            flag: 'emergencyAlerts',
          },
        ],
      },
      {
        group: 'Sharing & Societies',
        items: [
          {
            to: '/dashboard/family',
            label: t.dashboard.family,
            icon: Users,
            flag: 'familySharing',
          },
          {
            to: '/organization/dashboard',
            label: t.dashboard.organization,
            icon: Building2,
            flag: 'organizationPortal',
          },
        ],
      },
      {
        group: 'Billing & Preferences',
        items: [
          {
            to: '/dashboard/documents',
            label: t.dashboard.documents,
            icon: FileText,
            flag: 'vehicleDocumentsVault',
          },
          {
            to: '/dashboard/orders',
            label: t.dashboard.orders,
            icon: ShoppingBag,
            flag: 'storeOrders',
          },
          { to: '/dashboard/settings', label: t.dashboard.settings, icon: Settings },
        ],
      },
    ];

    return rawGroups
      .map((g) => ({
        ...g,
        items: g.items.filter((item) => !item.flag || isEnabled(item.flag)),
      }))
      .filter((g) => g.items.length > 0);
  }, [isEnabled, t]);

  const adminNavItems = useMemo(
    () =>
      isAdmin
        ? [
            {
              to: '/admin',
              label: isSuperAdmin ? 'Super Admin Console' : t.dashboard.admin,
              icon: ShieldCheck,
            },
            {
              to: '/admin/gateways',
              label: 'Payment Gateways',
              icon: CreditCard,
            },
            {
              to: '/admin/flags',
              label: 'Feature Flags',
              icon: Sliders,
            },
            {
              to: '/admin/societies',
              label: 'Societies Directory',
              icon: Building2,
            },
          ]
        : [],
    [isAdmin, isSuperAdmin, t.dashboard.admin]
  );

  const isNavItemActive = (to: string) => {
    if (to === '/organization/dashboard') {
      return location.pathname.startsWith('/organization');
    }
    if (to === '/admin') {
      return (
        location.pathname === '/admin' ||
        location.pathname === '/admin/tags' ||
        location.pathname === '/admin/users' ||
        location.pathname === '/admin/system'
      );
    }
    return location.pathname === to;
  };

  const handleLogout = async () => {
    await logout();
    navigate('/');
  };

  const handleResend = async () => {
    await resendVerification();
    setVerificationMsg('Verification email sent. Check your inbox and click Refresh Status.');
  };

  const renderSidebarNav = (closeDrawer?: () => void) => (
    <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
      {navGroups.map((group) => (
        <div key={group.group}>
          <p className="px-3 pb-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-400">
            {group.group}
          </p>
          <div className="space-y-1">
            {group.items.map((item) => {
              const Icon = item.icon;
              const active = isNavItemActive(item.to);
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  onClick={closeDrawer}
                  className={`flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                    active
                      ? 'bg-[#FFC900] text-[#0B1D33] font-semibold'
                      : 'text-slate-300 hover:bg-[#07182B] hover:text-white'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </Link>
              );
            })}
          </div>
        </div>
      ))}

      {adminNavItems.length > 0 && (
        <div className="border-t border-slate-800 pt-4">
          <p className="px-3 pb-1.5 text-[10px] font-bold uppercase tracking-wider text-amber-400">
            Admin &amp; Platform Control
          </p>
          <div className="space-y-1">
            {adminNavItems.map((item) => {
              const Icon = item.icon;
              const active = isNavItemActive(item.to);
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  onClick={closeDrawer}
                  className={`flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                    active
                      ? 'bg-[#FFC900] text-[#0B1D33] font-semibold'
                      : 'text-slate-300 hover:bg-[#07182B] hover:text-white'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </Link>
              );
            })}
          </div>
        </div>
      )}
    </nav>
  );

  return (
    <div className="min-h-screen flex bg-[#F5F7FA] text-[#0B1D33]">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex w-64 shrink-0 flex-col border-r border-[#E2E8F0] bg-[#0B1D33] text-white">
        <div className="flex h-16 items-center justify-between border-b border-slate-800 px-6">
          <Link to="/" className="font-display text-xl font-extrabold tracking-tight text-white">
            Car<span className="text-[#FFC900]">Ping</span>
          </Link>
        </div>

        {renderSidebarNav()}

        <div className="border-t border-slate-800 p-4">
          <p className="truncate text-sm font-semibold text-white">
            {profile?.fullName || firebaseUser?.displayName || 'CarPing User'}
          </p>
          <p className="truncate text-xs text-slate-400">{firebaseUser?.email}</p>
          <button
            type="button"
            onClick={handleLogout}
            className="mt-3 flex w-full items-center justify-center gap-2 rounded-lg border border-slate-700 px-3 py-2 text-xs font-medium text-slate-300 transition-colors hover:bg-[#07182B] hover:text-white"
          >
            <LogOut className="h-3.5 w-3.5" />
            {t.dashboard.logout}
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {sidebarOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-black/50"
            onClick={() => setSidebarOpen(false)}
          />
          <aside className="relative z-10 flex w-72 flex-col bg-[#0B1D33] text-white">
            <div className="flex h-16 items-center justify-between border-b border-slate-800 px-5">
              <span className="font-display text-lg font-extrabold">
                Car<span className="text-[#FFC900]">Ping</span>
              </span>
              <button
                type="button"
                onClick={() => setSidebarOpen(false)}
                className="p-2 text-slate-300"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            {renderSidebarNav(() => setSidebarOpen(false))}
            <div className="border-t border-slate-800 p-4">
              <button
                type="button"
                onClick={handleLogout}
                className="flex w-full items-center justify-center gap-2 rounded-lg border border-slate-700 px-3 py-2 text-xs text-slate-300"
              >
                <LogOut className="h-3.5 w-3.5" />
                {t.dashboard.logout}
              </button>
            </div>
          </aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0">
        <header className="sticky top-0 z-30 flex h-16 items-center justify-between border-b border-[#E2E8F0] bg-white px-4 sm:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-[#E2E8F0] lg:hidden"
              aria-label="Open menu"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="min-w-0">
              {breadcrumb && (
                <p className="text-xs text-[#64748B] truncate">{breadcrumb}</p>
              )}
              <h1 className="font-display text-lg font-bold text-[#0B1D33] truncate">
                {title}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <NotificationBellControl />
            {isEnabled('storeOrders') && (
              <Link
                to="/order"
                className="rounded-lg bg-[#FFC900] px-3.5 py-2 text-xs font-bold text-[#0B1D33] hover:bg-[#eab800] whitespace-nowrap"
              >
                Order QR
              </Link>
            )}
          </div>
        </header>

        {firebaseUser && !firebaseUser.emailVerified && (
          <div className="border-b border-amber-200 bg-amber-50 px-4 py-3 sm:px-6">
            <div className="flex flex-wrap items-center justify-between gap-3 text-sm text-amber-900">
              <div className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 text-amber-700" />
                <span>
                  Please verify your email address ({firebaseUser.email}) to activate tags and manage vehicles.
                  {verificationMsg && ` ${verificationMsg}`}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleResend}
                  className="rounded-md border border-amber-300 bg-white px-3 py-1 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                >
                  Resend Email
                </button>
                <button
                  type="button"
                  onClick={() => void refreshUserSession()}
                  className="inline-flex items-center gap-1 rounded-md bg-amber-900 px-3 py-1 text-xs font-semibold text-white hover:bg-amber-800"
                >
                  <RefreshCw className="h-3 w-3" />
                  Refresh Status
                </button>
              </div>
            </div>
          </div>
        )}

        <main className="flex-1 p-4 sm:p-6 lg:p-8">{children}</main>
      </div>
    </div>
  );
}
