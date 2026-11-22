import React from 'react';
import { Link } from 'react-router-dom';
import {
  ShieldCheck,
  KeyRound,
  MessageSquare,
  PhoneOff,
  Building2,
  Truck,
  ArrowRight,
  QrCode,
  FileCheck,
  Users,
} from 'lucide-react';
import { PublicLayout } from '../../layouts/PublicLayout.tsx';
import { QrSticker } from '../../components/QrSticker.tsx';
import { useLanguage } from '../../contexts/LanguageContext.tsx';
import heroCarWindshieldImg from '../../assets/images/hero_car_windshield_1794747803979.jpg';
import usecaseSocietyParkingImg from '../../assets/images/usecase_society_parking_1794747804621.jpg';
import usecaseFleetOfficeImg from '../../assets/images/usecase_fleet_office_1794747806355.jpg';

export function HomePage() {
  const { t } = useLanguage();
  const sampleScanUrl =
    typeof window !== 'undefined'
      ? `${window.location.origin}/activate-tag`
      : 'https://carping.learncraft.in/activate-tag';

  return (
    <PublicLayout>
      {/* Hero Section */}
      <section className="border-b border-[#E2E8F0] bg-white">
        <div className="mx-auto grid max-w-7xl grid-cols-1 items-stretch gap-10 px-4 py-12 sm:px-6 lg:grid-cols-12 lg:py-20 lg:px-8">
          <div className="flex flex-col justify-center lg:col-span-6">
            <p className="text-xs font-semibold tracking-wide text-[#168B8B]">
              Privacy-first vehicle communication · India
            </p>
            <h1
              className="mt-3 font-display text-4xl font-extrabold tracking-tight text-[#0B1D33] sm:text-5xl"
              style={{ textWrap: 'balance' }}
            >
              {t.hero.headline}
            </h1>
            <p className="mt-5 max-w-xl text-base leading-relaxed text-[#64748B] sm:text-lg">
              {t.hero.subheading}
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-4">
              <Link
                to="/order"
                className="inline-flex items-center gap-2 rounded-xl bg-[#FFC900] px-6 py-3.5 text-sm font-bold text-[#0B1D33] shadow-sm transition-colors hover:bg-[#eab800] whitespace-nowrap"
              >
                {t.hero.ctaPrimary}
                <ArrowRight className="h-4 w-4" />
              </Link>
              <Link
                to="/how-it-works"
                className="inline-flex items-center gap-2 rounded-xl border border-[#E2E8F0] bg-white px-6 py-3.5 text-sm font-semibold text-[#0B1D33] transition-colors hover:bg-[#F5F7FA] whitespace-nowrap"
              >
                {t.hero.ctaSecondary}
              </Link>
            </div>

            <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-2 border-t border-[#E2E8F0] pt-6 text-xs font-medium text-[#64748B]">
              <span>Someone scans. You stay private.</span>
              <span aria-hidden="true">·</span>
              <span>No app needed for visitors</span>
              <span aria-hidden="true">·</span>
              <span>PIN-protected physical stickers</span>
            </div>
          </div>

          <div className="relative lg:col-span-6">
            <div className="relative h-full min-h-[340px] overflow-hidden rounded-2xl border border-[#E2E8F0] bg-[#0B1D33]">
              <img
                src={heroCarWindshieldImg}
                alt="Parked SUV in Indian residential courtyard with CarPing windshield QR sticker"
                referrerPolicy="no-referrer"
                className="h-full w-full object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#07182B]/80 via-[#07182B]/20 to-transparent" />
              <div className="absolute bottom-5 left-5 right-5 flex items-end justify-between gap-4">
                <div className="text-white">
                  <p className="font-display text-sm font-bold">
                    Windshield QR Tag · Active
                  </p>
                  <p className="mt-0.5 text-xs text-slate-200">
                    Scan with any phone camera to send a private parking alert
                  </p>
                </div>
                <div className="hidden sm:block shrink-0 rounded-xl bg-white p-2 shadow-lg">
                  <div className="w-24 overflow-hidden rounded-lg border border-[#E2E8F0] text-center">
                    <div className="bg-[#FFC900] py-0.5 text-[8px] font-extrabold text-[#0B1D33]">
                      CARPING
                    </div>
                    <div className="bg-white p-1.5 flex items-center justify-center">
                      <QrCode className="h-12 w-12 text-[#0B1D33]" />
                    </div>
                    <div className="bg-[#FFC900] py-0.5 text-[7px] font-bold text-[#0B1D33]">
                      SCAN. ALERT.
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* How It Works */}
      <section className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
        <div className="max-w-2xl">
          <p className="text-xs font-semibold uppercase tracking-wider text-[#168B8B]">
            How CarPing Works
          </p>
          <h2 className="mt-2 font-display text-3xl font-bold tracking-tight text-[#0B1D33]">
            {t.howItWorksTitle}
          </h2>
        </div>

        <div className="mt-10 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-4">
          {t.steps.map((step) => (
            <div
              key={step.num}
              className="rounded-2xl border border-[#E2E8F0] bg-white p-6"
            >
              <p className="font-mono-tabular text-sm font-bold text-[#168B8B]">
                {step.num}
              </p>
              <h3 className="mt-3 font-display text-lg font-bold text-[#0B1D33]">
                {step.title}
              </h3>
              <p className="mt-2 text-sm leading-relaxed text-[#64748B]">
                {step.desc}
              </p>
            </div>
          ))}
        </div>
      </section>

      {/* Full-Width Navy Benefits Section */}
      <section className="bg-[#0B1D33] text-white">
        <div className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
          <div className="max-w-2xl">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#FFC900]">
              Why CarPing
            </p>
            <h2 className="mt-2 font-display text-3xl font-bold tracking-tight text-white">
              Built for Privacy, Speed and Control.
            </h2>
            <p className="mt-3 text-sm text-slate-300">
              Displaying a mobile number on your dashboard invites spam calls and privacy misuse. CarPing replaces phone numbers with cryptographically protected QR tags.
            </p>
          </div>

          <div className="mt-10 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {[
              {
                icon: ShieldCheck,
                title: 'Private Communication',
                desc: 'Neither the visitor nor the vehicle owner sees each other’s personal mobile number during alerts or messaging.',
              },
              {
                icon: KeyRound,
                title: 'Secure QR Activation PIN',
                desc: 'Every physical sticker requires a separate 12-character one-time PIN inside sealed packaging so nobody can hijack an unactivated sticker.',
              },
              {
                icon: MessageSquare,
                title: 'Anonymous Two-Way Chat',
                desc: 'Visitors receive a secure conversation link immediately after scanning—works seamlessly even without masked calling.',
              },
              {
                icon: PhoneOff,
                title: 'Call Toggle Control',
                desc: 'Disable calls anytime while keeping instant parking alerts, emergency notifications, and private chat active.',
              },
              {
                icon: Users,
                title: 'Multiple & Family Vehicles',
                desc: 'Manage your car, bike, scooter, and family vehicles from one unified dashboard with role-based sharing.',
              },
              {
                icon: FileCheck,
                title: 'Document Expiry Reminders',
                desc: 'Track Insurance, PUC, Permit, and Fitness expiries with automated 30, 15, 7, and 1-day alerts.',
              },
            ].map((b) => {
              const Icon = b.icon;
              return (
                <div
                  key={b.title}
                  className="rounded-2xl border border-slate-800 bg-[#07182B] p-6"
                >
                  <Icon className="h-6 w-6 text-[#FFC900]" />
                  <h3 className="mt-4 font-display text-lg font-bold text-white">
                    {b.title}
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-slate-300">
                    {b.desc}
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Live Sticker Preview + Digital QR */}
      <section className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 items-center gap-12 rounded-2xl border border-[#E2E8F0] bg-white p-8 lg:grid-cols-12 lg:p-12">
          <div className="lg:col-span-7">
            <p className="text-xs font-semibold uppercase tracking-wider text-[#168B8B]">
              Physical & Digital QR Ready
            </p>
            <h2 className="mt-2 font-display text-3xl font-bold text-[#0B1D33]">
              High-Contrast Windshield Sticker & Instant Digital Printouts
            </h2>
            <p className="mt-4 text-sm leading-relaxed text-[#64748B]">
              Don’t wait for shipping if you need protection today. Generate a digital QR immediately in your dashboard, download a print-ready PNG or A4 PDF sheet, or order weatherproof windshield stickers with sealed single-use activation cards.
            </p>
            <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="rounded-xl border border-[#E2E8F0] bg-[#F5F7FA] p-4">
                <p className="font-display text-sm font-bold text-[#0B1D33]">
                  Digital QR · ₹149
                </p>
                <p className="mt-1 text-xs text-[#64748B]">
                  Instant activation, PNG & A4 PDF printouts, pause or revoke anytime.
                </p>
              </div>
              <div className="rounded-xl border border-[#E2E8F0] bg-[#F5F7FA] p-4">
                <p className="font-display text-sm font-bold text-[#0B1D33]">
                  Physical Car Sticker · ₹299
                </p>
                <p className="mt-1 text-xs text-[#64748B]">
                  UV windshield decal + sealed 12-char PIN card delivered to your doorstep.
                </p>
              </div>
            </div>
            <div className="mt-7 flex flex-wrap gap-3">
              <Link
                to="/order"
                className="rounded-xl bg-[#FFC900] px-5 py-3 text-sm font-bold text-[#0B1D33] hover:bg-[#eab800]"
              >
                Order Physical or Digital QR
              </Link>
              <Link
                to="/activate-tag"
                className="rounded-xl border border-[#E2E8F0] bg-white px-5 py-3 text-sm font-semibold text-[#0B1D33] hover:bg-[#F5F7FA]"
              >
                Activate Existing Sticker
              </Link>
            </div>
          </div>

          <div className="flex justify-center lg:col-span-5">
            <QrSticker
              scanUrl={sampleScanUrl}
              tagId="CARPING-PREVIEW"
              showActions
            />
          </div>
        </div>
      </section>

      {/* Use Cases */}
      <section className="border-t border-[#E2E8F0] bg-white">
        <div className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:px-8">
          <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-[#168B8B]">
                Built for India
              </p>
              <h2 className="mt-2 font-display text-3xl font-bold text-[#0B1D33]">
                From Individual Cars to Gated Societies & Commercial Fleets
              </h2>
            </div>
            <Link
              to="/use-cases"
              className="text-sm font-semibold text-[#0B1D33] underline decoration-[#FFC900] decoration-2 underline-offset-4"
            >
              Explore all use cases
            </Link>
          </div>

          <div className="mt-10 grid grid-cols-1 gap-8 lg:grid-cols-2">
            <div className="overflow-hidden rounded-2xl border border-[#E2E8F0] bg-[#F5F7FA]">
              <img
                src={usecaseSocietyParkingImg}
                alt="Indian housing society covered parking with marked slots"
                referrerPolicy="no-referrer"
                className="h-60 w-full object-cover"
              />
              <div className="p-6">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#168B8B]">
                  <Building2 className="h-4 w-4" />
                  <span>Apartments & Housing Societies</span>
                </div>
                <h3 className="mt-2 font-display text-xl font-bold text-[#0B1D33]">
                  Resident Parking & Security Guard Portal
                </h3>
                <p className="mt-2 text-sm text-[#64748B]">
                  Residents and gate security can alert vehicle owners about wrong slot parking or blocked driveways without circulating residents’ personal mobile numbers in WhatsApp groups.
                </p>
              </div>
            </div>

            <div className="overflow-hidden rounded-2xl border border-[#E2E8F0] bg-[#F5F7FA]">
              <img
                src={usecaseFleetOfficeImg}
                alt="Corporate tech park and electric vehicle fleet parking"
                referrerPolicy="no-referrer"
                className="h-60 w-full object-cover"
              />
              <div className="p-6">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#168B8B]">
                  <Truck className="h-4 w-4" />
                  <span>Offices & Commercial Fleets</span>
                </div>
                <h3 className="mt-2 font-display text-xl font-bold text-[#0B1D33]">
                  Bulk QR Inventory & Fleet Incident Tracking
                </h3>
                <p className="mt-2 text-sm text-[#64748B]">
                  Import vehicles via CSV, generate bulk branded stickers with sealed activation inventory, and track parking incidents and resolution times across multiple parking zones.
                </p>
              </div>
            </div>
          </div>
        </div>
      </section>
    </PublicLayout>
  );
}
