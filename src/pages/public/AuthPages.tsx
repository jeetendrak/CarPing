import React, { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { doc, setDoc, serverTimestamp } from 'firebase/firestore';
import { Check, ArrowRight } from 'lucide-react';
import { PublicLayout } from '../../layouts/PublicLayout.tsx';
import { useAuth } from '../../contexts/AuthContext.tsx';
import { useLanguage } from '../../contexts/LanguageContext.tsx';
import { db } from '../../services/firebase.ts';
import { createDigitalTagDirect, isJsonResponse } from '../../services/tagFallback.ts';
import { apiFetch } from '../../services/apiClient.ts';
import { normalizeContactNumber } from '../../services/contactNumber.ts';
import { defaultNotificationPreferences } from '../../services/notificationPreferences.ts';
import type { LanguageCode, Vehicle, VehicleType } from '../../types/index.ts';

function GoogleLogo({ className = 'h-5 w-5' }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <path
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
        fill="#4285F4"
      />
      <path
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
        fill="#34A853"
      />
      <path
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
        fill="#FBBC05"
      />
      <path
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
        fill="#EA4335"
      />
    </svg>
  );
}

function formatFirebaseAuthError(err: unknown, fallback: string): string {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';
  const msg = err instanceof Error ? err.message : '';

  if (
    code === 'auth/invalid-credential' ||
    code === 'auth/wrong-password' ||
    code === 'auth/user-not-found' ||
    msg.includes('auth/invalid-credential')
  ) {
    return 'Incorrect email or password, or this account uses Google Sign-In (or has not been registered yet). Click "Continue with Google" above, create an account below, or use "Forgot password?".';
  }
  if (code === 'auth/operation-not-allowed' || msg.includes('auth/operation-not-allowed')) {
    return 'Email/Password sign-in is not enabled in Firebase Authentication yet. Please use "Continue with Google" above, or enable Email/Password in Firebase Console → Authentication → Sign-in method.';
  }
  if (code === 'auth/email-already-in-use' || msg.includes('auth/email-already-in-use')) {
    return 'An account with this email already exists. Please sign in or use Google Sign-In.';
  }
  if (code === 'auth/weak-password' || msg.includes('auth/weak-password')) {
    return 'Password must be at least 6 characters long.';
  }
  if (code === 'auth/unauthorized-domain' || msg.includes('auth/unauthorized-domain')) {
    return `Domain "${window.location.hostname}" is not listed in Firebase Console → Authentication → Settings → Authorized domains.`;
  }
  if (code === 'auth/popup-blocked' || msg.includes('auth/popup-blocked')) {
    return 'Sign-in popup was blocked by your browser. Please allow popups for this site and try again.';
  }
  if (
    code === 'auth/popup-closed-by-user' ||
    code === 'auth/cancelled-popup-request' ||
    msg.includes('auth/popup-closed-by-user')
  ) {
    return 'Google Sign-In popup was closed before finishing. Please try again.';
  }
  if (code === 'auth/too-many-requests' || msg.includes('auth/too-many-requests')) {
    return 'Too many failed attempts. Please wait a few minutes or reset your password.';
  }
  return msg || fallback;
}

export function LoginPage() {
  const { signInWithGoogle, signInEmail, resetPassword } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const redirectTo = searchParams.get('redirect') || '/dashboard';

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [busy, setBusy] = useState(false);

  const handleGoogle = async () => {
    setError('');
    setBusy(true);
    try {
      await signInWithGoogle();
      navigate(redirectTo);
    } catch (err) {
      setError(formatFirebaseAuthError(err, 'Google Sign-In failed'));
    } finally {
      setBusy(false);
    }
  };

  const handleEmailLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await signInEmail(email, password);
      navigate(redirectTo);
    } catch (err) {
      setError(formatFirebaseAuthError(err, 'Invalid email or password'));
    } finally {
      setBusy(false);
    }
  };

  const handleResetPassword = async () => {
    if (!email) {
      setError('Enter your email address first to send a password reset link.');
      return;
    }
    setError('');
    try {
      await resetPassword(email);
      setInfo('Password reset link sent to your email.');
    } catch (err) {
      setError(formatFirebaseAuthError(err, 'Could not send reset email'));
    }
  };

  return (
    <PublicLayout>
      <div className="mx-auto max-w-md px-4 py-14 sm:px-6">
        <div className="rounded-2xl border border-[#E2E8F0] bg-white p-8">
          <h1 className="font-display text-2xl font-extrabold text-[#0B1D33]">
            Sign In to CarPing
          </h1>
          <p className="mt-1 text-sm text-[#64748B]">
            Manage your vehicles, QR stickers, and private alerts.
          </p>

          {error && (
            <div className="mt-4 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">
              {error}
            </div>
          )}
          {info && (
            <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800">
              {info}
            </div>
          )}

          <button
            type="button"
            onClick={handleGoogle}
            disabled={busy}
            className="mt-6 flex w-full items-center justify-center gap-2.5 rounded-xl border border-[#E2E8F0] bg-white px-4 py-3 text-sm font-semibold text-[#0B1D33] transition-colors hover:bg-[#F5F7FA] disabled:opacity-60"
          >
            <GoogleLogo className="h-5 w-5 shrink-0" />
            <span>Continue with Google</span>
          </button>

          <div className="my-5 flex items-center gap-3 text-xs text-[#64748B]">
            <div className="h-px flex-1 bg-[#E2E8F0]" />
            <span>or sign in with email</span>
            <div className="h-px flex-1 bg-[#E2E8F0]" />
          </div>

          <form onSubmit={handleEmailLogin} className="space-y-4">
            <div>
              <label className="block text-xs font-semibold text-[#0B1D33]">Email</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3.5 py-2.5 text-sm"
              />
            </div>
            <div>
              <div className="flex items-center justify-between">
                <label className="block text-xs font-semibold text-[#0B1D33]">Password</label>
                <button
                  type="button"
                  onClick={handleResetPassword}
                  className="text-xs font-semibold text-[#168B8B] hover:underline"
                >
                  Forgot password?
                </button>
              </div>
              <input
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3.5 py-2.5 text-sm"
              />
            </div>

            <button
              type="submit"
              disabled={busy}
              className="w-full rounded-xl bg-[#FFC900] px-4 py-3 text-sm font-bold text-[#0B1D33] hover:bg-[#eab800] disabled:opacity-60"
            >
              {busy ? 'Signing in...' : 'Sign In'}
            </button>
          </form>

          <p className="mt-6 text-center text-xs text-[#64748B]">
            New to CarPing?{' '}
            <Link to="/register" className="font-bold text-[#0B1D33] underline">
              Create your owner account
            </Link>
          </p>
        </div>
      </div>
    </PublicLayout>
  );
}

export function RegisterPage() {
  const { registerEmail, signInWithGoogle, firebaseUser, getIdToken } = useAuth();
  const { setLanguage } = useLanguage();
  const navigate = useNavigate();

  const [step, setStep] = useState(1);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  // Step 1
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [preferredLanguage, setPreferredLanguage] = useState<LanguageCode>('en');
  const [acceptedTerms, setAcceptedTerms] = useState(false);

  // Step 2
  const [vehicleType, setVehicleType] = useState<VehicleType>('car');
  const [brand, setBrand] = useState('');
  const [model, setModel] = useState('');
  const [registrationNumber, setRegistrationNumber] = useState('');
  const [colour, setColour] = useState('');
  const [description, setDescription] = useState('');
  const [parkingLocation, setParkingLocation] = useState('');
  const [parkingSlot, setParkingSlot] = useState('');

  // Step 3
  const [prefs, setPrefs] = useState({
    ...defaultNotificationPreferences(),
    allowAnonymousMessages: true,
    allowMaskedCalls: false,
    enableEmergencyNotifications: true,
  });

  // Step 4
  const [qrChoice, setQrChoice] = useState<'digital' | 'physical'>('digital');

  const handleStep1 = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    if (!acceptedTerms) {
      setError('Please accept the Terms & Conditions and Privacy Policy.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    const normalizedPhone = normalizeContactNumber(phone);
    if (normalizedPhone === null) {
      setError('Enter a valid Indian or international phone number.');
      return;
    }
    setBusy(true);
    try {
      setLanguage(preferredLanguage);
      setPhone(normalizedPhone);
      await registerEmail({ fullName, email, phone: normalizedPhone, password, preferredLanguage });
      setStep(2);
    } catch (err) {
      setError(formatFirebaseAuthError(err, 'Registration failed'));
    } finally {
      setBusy(false);
    }
  };

  const handleGoogleOnboarding = async () => {
    setError('');
    setBusy(true);
    try {
      await signInWithGoogle();
      setStep(2);
    } catch (err) {
      setError(formatFirebaseAuthError(err, 'Google Sign-In failed'));
    } finally {
      setBusy(false);
    }
  };

  const handleCompleteOnboarding = async () => {
    if (!firebaseUser) {
      navigate('/login');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const uid = firebaseUser.uid;
      const normalizedPhone = normalizeContactNumber(phone);
      if (normalizedPhone === null) {
        throw new Error('Enter a valid Indian or international phone number.');
      }
      const vehicleId = `veh_${Date.now().toString(36)}`;
      if (firebaseUser.emailVerified) {
        const vehicleData: Vehicle = {
          vehicleId,
          ownerId: uid,
          vehicleType,
          brand: brand || 'Vehicle',
          model: model || 'Standard',
          registrationNumber: registrationNumber || 'PENDING',
          colour,
          description,
          parkingLocation,
          parkingSlot,
          publicDisplaySettings: {
            allowAnonymousMessages: prefs.allowAnonymousMessages,
            allowMaskedCalls: prefs.allowMaskedCalls,
            allowEmergency: prefs.enableEmergencyNotifications,
          },
          status: 'active',
        };
        await setDoc(doc(db, 'vehicles', vehicleId), {
          ...vehicleData,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });

        await setDoc(
          doc(db, 'privateProfiles', uid),
          {
            userId: uid,
            email: firebaseUser.email || email,
            phone: normalizedPhone,
            whatsappNumber: '',
            phoneVerificationStatus: 'unverified',
            whatsappVerificationStatus: 'unverified',
            preferences: {
              inAppAlerts: prefs.inAppAlerts,
              emailAlerts: prefs.emailAlerts,
              smsAlerts: prefs.smsAlerts,
              whatsappAlerts: prefs.whatsappAlerts,
            },
            privacySettings: {
              allowAnonymousMessages: prefs.allowAnonymousMessages,
              allowMaskedCalls: prefs.allowMaskedCalls,
              enableEmergencyNotifications: prefs.enableEmergencyNotifications,
            },
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );

        if (qrChoice === 'digital') {
          const idToken = await getIdToken();
          let handled = false;
          if (idToken) {
            const res = await apiFetch('/api/tags/generate-digital', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${idToken}`,
              },
              body: JSON.stringify({ vehicleId }),
            });
            if (isJsonResponse(res)) {
              handled = true;
            }
          }
          if (!handled) {
            await createDigitalTagDirect(uid, vehicleData).catch(() => {});
          }
          navigate('/dashboard/tags');
          return;
        } else {
          navigate('/order?product=prod_physical_car');
          return;
        }
      }
      navigate('/dashboard');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not complete vehicle setup');
    } finally {
      setBusy(false);
    }
  };

  return (
    <PublicLayout>
      <div className="mx-auto max-w-2xl px-4 py-12 sm:px-6">
        <div className="rounded-2xl border border-[#E2E8F0] bg-white p-6 sm:p-8">
          <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-4">
            <div>
              <h1 className="font-display text-2xl font-extrabold text-[#0B1D33]">
                Create Your CarPing Account
              </h1>
              <p className="text-xs text-[#64748B]">
                Step {step} of 4 · Account, Vehicle, Privacy & QR Setup
              </p>
            </div>
            <div className="flex gap-1.5">
              {[1, 2, 3, 4].map((s) => (
                <span
                  key={s}
                  className={`h-2 w-7 rounded-full ${
                    s <= step ? 'bg-[#FFC900]' : 'bg-slate-200'
                  }`}
                />
              ))}
            </div>
          </div>

          {error && (
            <div className="mt-4 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">
              {error}
            </div>
          )}

          {step === 1 && (
            <div className="mt-6">
              <button
                type="button"
                onClick={handleGoogleOnboarding}
                disabled={busy}
                className="flex w-full items-center justify-center gap-2.5 rounded-xl border border-[#E2E8F0] bg-white px-4 py-3 text-sm font-semibold text-[#0B1D33] transition-colors hover:bg-[#F5F7FA] disabled:opacity-60"
              >
                <GoogleLogo className="h-5 w-5 shrink-0" />
                <span>Quick Sign Up with Google (Instant Email Verification)</span>
              </button>

              <div className="my-5 flex items-center gap-3 text-xs text-[#64748B]">
                <div className="h-px flex-1 bg-[#E2E8F0]" />
                <span>or register with email & password</span>
                <div className="h-px flex-1 bg-[#E2E8F0]" />
              </div>

              <form onSubmit={handleStep1} className="space-y-4">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-semibold text-[#0B1D33]">Full Name</label>
                    <input
                      type="text"
                      required
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#0B1D33]">Mobile Number (Private)</label>
                    <input
                      type="tel"
                      required
                      placeholder="+91 98XXXXXXXX"
                      value={phone}
                      onChange={(e) => setPhone(e.target.value)}
                      className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-semibold text-[#0B1D33]">Email Address</label>
                    <input
                      type="email"
                      required
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#0B1D33]">Preferred Language</label>
                    <select
                      value={preferredLanguage}
                      onChange={(e) => setPreferredLanguage(e.target.value as LanguageCode)}
                      className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                    >
                      <option value="en">English</option>
                      <option value="hi">हिन्दी (Hindi)</option>
                      <option value="mr">मराठी (Marathi)</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-semibold text-[#0B1D33]">Password</label>
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-[#0B1D33]">Confirm Password</label>
                    <input
                      type="password"
                      required
                      minLength={6}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                    />
                  </div>
                </div>

                <label className="flex items-start gap-2 text-xs text-[#64748B]">
                  <input
                    type="checkbox"
                    checked={acceptedTerms}
                    onChange={(e) => setAcceptedTerms(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>
                    I agree to CarPing’s{' '}
                    <Link to="/terms" className="underline text-[#0B1D33]">Terms</Link> and{' '}
                    <Link to="/privacy-policy" className="underline text-[#0B1D33]">Privacy Policy</Link>.
                  </span>
                </label>

                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-[#FFC900] px-4 py-3 text-sm font-bold text-[#0B1D33] hover:bg-[#eab800]"
                >
                  {busy ? 'Creating Account...' : 'Continue to Vehicle Setup'}
                  <ArrowRight className="h-4 w-4" />
                </button>
              </form>
            </div>
          )}

          {step === 2 && (
            <div className="mt-6 space-y-4">
              <h2 className="font-display text-lg font-bold text-[#0B1D33]">
                Register Your First Vehicle
              </h2>
              <p className="text-xs text-[#64748B]">
                Your registration number stays private and is never displayed on public QR scan pages.
              </p>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label className="block text-xs font-semibold text-[#0B1D33]">Vehicle Type</label>
                  <select
                    value={vehicleType}
                    onChange={(e) => setVehicleType(e.target.value as VehicleType)}
                    className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                  >
                    <option value="car">Car</option>
                    <option value="bike">Motorcycle / Bike</option>
                    <option value="scooter">Scooter</option>
                    <option value="ev">Electric Vehicle</option>
                    <option value="commercial">Commercial</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#0B1D33]">Registration Number (Private)</label>
                  <input
                    type="text"
                    required
                    placeholder="MH 12 AB 1234"
                    value={registrationNumber}
                    onChange={(e) => setRegistrationNumber(e.target.value.toUpperCase())}
                    className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 font-mono-tabular text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#0B1D33]">Brand</label>
                  <input
                    type="text"
                    required
                    placeholder="Tata / Hyundai / Honda"
                    value={brand}
                    onChange={(e) => setBrand(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#0B1D33]">Model</label>
                  <input
                    type="text"
                    required
                    placeholder="Nexon / Creta / Activa"
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#0B1D33]">Colour</label>
                  <input
                    type="text"
                    placeholder="Silver / White"
                    value={colour}
                    onChange={(e) => setColour(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#0B1D33]">Parking Slot (Optional)</label>
                  <input
                    type="text"
                    placeholder="B2-104"
                    value={parkingSlot}
                    onChange={(e) => setParkingSlot(e.target.value)}
                    className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#0B1D33]">Parking Location / Society (Optional)</label>
                <input
                  type="text"
                  placeholder="Palm Meadows Residency"
                  value={parkingLocation}
                  onChange={(e) => setParkingLocation(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-[#0B1D33]">Public Helper Description (Optional)</label>
                <input
                  type="text"
                  placeholder="Silver SUV near Tower B"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                />
              </div>
              <div className="flex justify-end pt-2">
                <button
                  type="button"
                  onClick={() => setStep(3)}
                  className="inline-flex items-center gap-2 rounded-xl bg-[#FFC900] px-5 py-2.5 text-sm font-bold text-[#0B1D33]"
                >
                  Next: Communication Preferences
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="mt-6 space-y-4">
              <h2 className="font-display text-lg font-bold text-[#0B1D33]">
                Communication & Privacy Controls
              </h2>
              <div className="space-y-3 rounded-xl border border-[#E2E8F0] bg-[#F5F7FA] p-4 text-sm">
                {[
                  { key: 'inAppAlerts', label: 'Receive In-App Dashboard Alerts' },
                  { key: 'emailAlerts', label: 'Receive Email Notifications' },
                  { key: 'whatsappAlerts', label: 'Receive WhatsApp Notifications (when configured)' },
                  { key: 'smsAlerts', label: 'Receive SMS Notifications (when configured)' },
                  { key: 'allowAnonymousMessages', label: 'Allow Anonymous Two-Way Messaging' },
                  { key: 'allowMaskedCalls', label: 'Allow Masked Calling (only when telephony is configured)' },
                  { key: 'enableEmergencyNotifications', label: 'Enable Emergency Notifications' },
                ].map((item) => (
                  <label key={item.key} className="flex items-center justify-between gap-4">
                    <span className="text-[#0B1D33]">{item.label}</span>
                    <input
                      type="checkbox"
                      checked={prefs[item.key as keyof typeof prefs]}
                      onChange={(e) =>
                        setPrefs({ ...prefs, [item.key]: e.target.checked })
                      }
                      className="h-4 w-4"
                    />
                  </label>
                ))}
              </div>
              <div className="flex justify-between pt-2">
                <button
                  type="button"
                  onClick={() => setStep(2)}
                  className="rounded-xl border border-[#E2E8F0] px-4 py-2.5 text-sm font-semibold"
                >
                  Back
                </button>
                <button
                  type="button"
                  onClick={() => setStep(4)}
                  className="inline-flex items-center gap-2 rounded-xl bg-[#FFC900] px-5 py-2.5 text-sm font-bold text-[#0B1D33]"
                >
                  Next: Select QR Option
                  <ArrowRight className="h-4 w-4" />
                </button>
              </div>
            </div>
          )}

          {step === 4 && (
            <div className="mt-6 space-y-4">
              <h2 className="font-display text-lg font-bold text-[#0B1D33]">
                Choose Your QR Tag
              </h2>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setQrChoice('digital')}
                  className={`rounded-xl border p-5 text-left ${
                    qrChoice === 'digital'
                      ? 'border-[#0B1D33] bg-[#F5F7FA] ring-2 ring-[#FFC900]'
                      : 'border-[#E2E8F0]'
                  }`}
                >
                  <p className="font-display text-base font-bold text-[#0B1D33]">
                    Instant Digital QR (₹149)
                  </p>
                  <p className="mt-1 text-xs text-[#64748B]">
                    Generated disabled; activates for scanning once payment is confirmed.
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => setQrChoice('physical')}
                  className={`rounded-xl border p-5 text-left ${
                    qrChoice === 'physical'
                      ? 'border-[#0B1D33] bg-[#F5F7FA] ring-2 ring-[#FFC900]'
                      : 'border-[#E2E8F0]'
                  }`}
                >
                  <p className="font-display text-base font-bold text-[#0B1D33]">
                    Physical Weatherproof Sticker
                  </p>
                  <p className="mt-1 text-xs text-[#64748B]">
                    Order sticker with sealed 12-char Activation PIN card.
                  </p>
                </button>
              </div>

              <div className="flex justify-between pt-4">
                <button
                  type="button"
                  onClick={() => setStep(3)}
                  className="rounded-xl border border-[#E2E8F0] px-4 py-2.5 text-sm font-semibold"
                >
                  Back
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleCompleteOnboarding}
                  className="inline-flex items-center gap-2 rounded-xl bg-[#FFC900] px-6 py-3 text-sm font-bold text-[#0B1D33] hover:bg-[#eab800]"
                >
                  <Check className="h-4 w-4" />
                  {busy ? 'Finishing Setup...' : 'Finish Onboarding'}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </PublicLayout>
  );
}
