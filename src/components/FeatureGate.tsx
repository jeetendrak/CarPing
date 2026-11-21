import React from 'react';
import { Link } from 'react-router-dom';
import { Lock } from 'lucide-react';
import { useFeatureFlags } from '../contexts/FeatureFlagsContext.tsx';
import { useAuth } from '../contexts/AuthContext.tsx';
import type { FeatureFlagKey } from '../types/index.ts';

export function FeatureGate({
  flag,
  title,
  description,
  children,
}: {
  flag: FeatureFlagKey;
  title: string;
  description?: string;
  children: React.ReactNode;
}) {
  const { isEnabled } = useFeatureFlags();
  const { isAdmin } = useAuth();

  if (isEnabled(flag)) {
    return <>{children}</>;
  }

  return (
    <div className="mx-auto max-w-2xl rounded-2xl border border-[#E2E8F0] bg-white p-8 text-center">
      <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-slate-100 text-[#64748B]">
        <Lock className="h-6 w-6" />
      </div>
      <h2 className="mt-4 font-display text-lg font-bold text-[#0B1D33]">
        {title} Is Currently Disabled
      </h2>
      <p className="mt-2 text-sm text-[#64748B]">
        {description ||
          'This module has been turned off by the platform administrator using Feature Flags.'}
      </p>
      <div className="mt-6 flex flex-wrap justify-center gap-3">
        <Link
          to="/dashboard"
          className="rounded-xl border border-[#E2E8F0] bg-white px-4 py-2 text-xs font-bold text-[#0B1D33] hover:bg-slate-50"
        >
          Back to Overview
        </Link>
        {isAdmin && (
          <Link
            to="/admin/flags"
            className="rounded-xl bg-[#FFC900] px-4 py-2 text-xs font-bold text-[#0B1D33] hover:bg-[#eab800]"
          >
            Manage in Feature Flags
          </Link>
        )}
      </div>
    </div>
  );
}
