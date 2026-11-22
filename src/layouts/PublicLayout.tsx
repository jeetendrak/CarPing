import React, { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Menu, X, Globe } from 'lucide-react';
import { useAuth } from '../contexts/AuthContext.tsx';
import { useFeatureFlags } from '../contexts/FeatureFlagsContext.tsx';
import { useLanguage } from '../contexts/LanguageContext.tsx';
import type { LanguageCode } from '../types/index.ts';

export function PublicLayout({ children }: { children: React.ReactNode }) {
  const { firebaseUser } = useAuth();
  const { isEnabled } = useFeatureFlags();
  const { language, setLanguage, t } = useLanguage();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const location = useLocation();

  const navLinks = [
    { to: '/how-it-works', label: t.nav.howItWorks },
    { to: '/features', label: t.nav.features },
    { to: '/pricing', label: t.nav.pricing },
    ...(isEnabled('storeOrders') ? [{ to: '/order', label: t.nav.order }] : []),
    ...(isEnabled('physicalStickerActivation')
      ? [{ to: '/activate-tag', label: t.nav.activate }]
      : []),
  ];

  return (
    <div className="min-h-screen flex flex-col bg-[#F5F7FA] text-[#0B1D33]">
      {/* 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-40 border-b border-[#E2E8F0] bg-white/95 backdrop-blur-md">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-8 px-4 sm:px-6 lg:px-8">
          {/* Zone 1: Single-line Brand Wordmark */}
          <Link
            to="/"
            className="font-display text-xl font-extrabold tracking-tight text-[#0B1D33] whitespace-nowrap shrink-0"
          >
            Car<span className="text-[#168B8B]">Ping</span>
          </Link>

          {/* Zone 2: 5 concise single-line nav links */}
          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-[#64748B]">
            {navLinks.map((item) => {
              const active = location.pathname === item.to;
              return (
                <Link
                  key={item.to}
                  to={item.to}
                  className={`whitespace-nowrap shrink-0 transition-colors hover:text-[#0B1D33] ${
                    active ? 'text-[#0B1D33] font-semibold underline decoration-[#FFC900] decoration-2 underline-offset-4' : ''
                  }`}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>

          {/* Zone 3: 1 Primary Action + Mobile Trigger */}
          <div className="flex items-center gap-3 shrink-0">
            <Link
              to={firebaseUser ? '/dashboard' : '/login'}
              className="hidden sm:inline-flex items-center justify-center rounded-lg bg-[#FFC900] px-4 py-2 text-sm font-bold text-[#0B1D33] transition-colors hover:bg-[#eab800] whitespace-nowrap shrink-0"
            >
              {firebaseUser ? t.nav.dashboard : t.nav.login}
            </Link>
            <button
              type="button"
              onClick={() => setMobileMenuOpen((v) => !v)}
              aria-label="Toggle navigation menu"
              className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-[#E2E8F0] text-[#0B1D33] md:hidden"
            >
              {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
          </div>
        </div>

        {mobileMenuOpen && (
          <div className="border-t border-[#E2E8F0] bg-white px-4 py-4 md:hidden">
            <div className="flex flex-col gap-3">
              {navLinks.map((item) => (
                <Link
                  key={item.to}
                  to={item.to}
                  onClick={() => setMobileMenuOpen(false)}
                  className="py-2 text-sm font-medium text-[#0B1D33]"
                >
                  {item.label}
                </Link>
              ))}
              <Link
                to="/use-cases"
                onClick={() => setMobileMenuOpen(false)}
                className="py-2 text-sm font-medium text-[#64748B]"
              >
                {t.nav.useCases}
              </Link>
              <Link
                to="/faq"
                onClick={() => setMobileMenuOpen(false)}
                className="py-2 text-sm font-medium text-[#64748B]"
              >
                {t.nav.faq}
              </Link>
              <Link
                to="/contact"
                onClick={() => setMobileMenuOpen(false)}
                className="py-2 text-sm font-medium text-[#64748B]"
              >
                {t.nav.contact}
              </Link>
              <Link
                to={firebaseUser ? '/dashboard' : '/login'}
                onClick={() => setMobileMenuOpen(false)}
                className="mt-2 inline-flex items-center justify-center rounded-lg bg-[#FFC900] px-4 py-2.5 text-sm font-bold text-[#0B1D33]"
              >
                {firebaseUser ? t.nav.dashboard : t.nav.login}
              </Link>
            </div>
          </div>
        )}
      </header>

      <main className="flex-1">{children}</main>

      <footer className="border-t border-[#E2E8F0] bg-[#0B1D33] text-white">
        <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 gap-8 md:grid-cols-4">
            <div>
              <p className="font-display text-xl font-extrabold tracking-tight text-white">
                Car<span className="text-[#FFC900]">Ping</span>
              </p>
              <p className="mt-2 text-sm text-slate-300">{t.tagline}</p>
              <p className="mt-3 text-xs text-slate-400">
                Privacy-first vehicle communication platform for Indian car owners, housing societies, and commercial fleets.
              </p>
              <div className="mt-4 space-y-1 text-xs text-slate-300">
                <p>
                  Mobile:{' '}
                  <a href="tel:+918485088836" className="font-mono-tabular font-semibold text-white hover:text-[#FFC900]">
                    +91 8485088836
                  </a>
                </p>
                <p>
                  Email:{' '}
                  <a href="mailto:support@carping.learncraft.in" className="font-semibold text-white hover:text-[#FFC900]">
                    support@carping.learncraft.in
                  </a>
                </p>
              </div>
            </div>

            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">Product</p>
              <ul className="mt-3 space-y-2 text-sm text-slate-300">
                <li><Link to="/how-it-works" className="hover:text-white">{t.nav.howItWorks}</Link></li>
                <li><Link to="/features" className="hover:text-white">{t.nav.features}</Link></li>
                <li><Link to="/use-cases" className="hover:text-white">{t.nav.useCases}</Link></li>
                <li><Link to="/pricing" className="hover:text-white">{t.nav.pricing}</Link></li>
              </ul>
            </div>

            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">Actions</p>
              <ul className="mt-3 space-y-2 text-sm text-slate-300">
                {isEnabled('storeOrders') && (
                  <li><Link to="/order" className="hover:text-white">{t.nav.order}</Link></li>
                )}
                {isEnabled('physicalStickerActivation') && (
                  <li><Link to="/activate-tag" className="hover:text-white">{t.nav.activate}</Link></li>
                )}
                <li><Link to="/faq" className="hover:text-white">{t.nav.faq}</Link></li>
                <li><Link to={firebaseUser ? '/dashboard' : '/login'} className="hover:text-white">{firebaseUser ? t.nav.dashboard : t.nav.login}</Link></li>
              </ul>
            </div>

            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                Policies &amp; Support
              </p>
              <ul className="mt-3 space-y-2 text-sm text-slate-300">
                <li><Link to="/contact" className="hover:text-white">Contact Us</Link></li>
                <li><Link to="/terms" className="hover:text-white">Terms &amp; Conditions</Link></li>
                <li><Link to="/refunds" className="hover:text-white">Refunds &amp; Cancellations</Link></li>
                <li><Link to="/privacy-policy" className="hover:text-white">Privacy Policy</Link></li>
              </ul>
              {isEnabled('multiLanguageSwitcher') && (
                <div className="mt-4 flex items-center gap-2">
                  <Globe className="h-4 w-4 text-slate-400" />
                  <select
                    aria-label="Select Language"
                    value={language}
                    onChange={(e) => setLanguage(e.target.value as LanguageCode)}
                    className="rounded-md border border-slate-700 bg-[#07182B] px-2.5 py-1.5 text-xs text-white focus:outline-none focus:ring-2 focus:ring-[#FFC900]"
                  >
                    <option value="en">English</option>
                    <option value="hi">हिन्दी (Hindi)</option>
                    <option value="mr">मराठी (Marathi)</option>
                  </select>
                </div>
              )}
            </div>
          </div>

          <div className="mt-10 flex flex-col items-center justify-between gap-4 border-t border-slate-800 pt-6 text-xs text-slate-400 sm:flex-row">
            <p>© {new Date().getFullYear()} CarPing. All rights reserved.</p>
            <p>Your vehicle · Your privacy · Your control</p>
          </div>
        </div>
      </footer>
    </div>
  );
}
