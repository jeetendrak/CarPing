import React, { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  collection,
  query,
  where,
  getDocs,
  doc,
  setDoc,
  serverTimestamp,
} from 'firebase/firestore';
import { CheckCircle2, KeyRound, ShieldCheck, Plus } from 'lucide-react';
import { PublicLayout } from '../../layouts/PublicLayout.tsx';
import { FeatureGate } from '../../components/FeatureGate.tsx';
import { useAuth } from '../../contexts/AuthContext.tsx';
import { db } from '../../services/firebase.ts';
import {
  activatePhysicalTagDirect,
  isJsonResponse,
} from '../../services/tagFallback.ts';
import { apiFetch, parseJsonResponse } from '../../services/apiClient.ts';
import type { Vehicle, VehicleType } from '../../types/index.ts';

export function ActivateTagPage() {
  const { firebaseUser, getIdToken } = useAuth();
  const [searchParams] = useSearchParams();
  const [tagInput, setTagInput] = useState(searchParams.get('tag') || '');
  const [activationPin, setActivationPin] = useState(
    (searchParams.get('pin') || '').toUpperCase()
  );
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [vehicleId, setVehicleId] = useState('');
  const [showQuickAdd, setShowQuickAdd] = useState(false);

  const [newVehicle, setNewVehicle] = useState({
    vehicleType: 'car' as VehicleType,
    brand: '',
    model: '',
    registrationNumber: '',
    colour: '',
  });

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [successMsg, setSuccessMsg] = useState('');

  useEffect(() => {
    if (!firebaseUser) return;
    const q = query(
      collection(db, 'vehicles'),
      where('ownerId', '==', firebaseUser.uid)
    );
    getDocs(q)
      .then((snap) => {
        const list = snap.docs.map((d) => d.data() as Vehicle);
        setVehicles(list);
        if (list.length > 0 && !vehicleId) {
          setVehicleId(list[0].vehicleId);
        }
      })
      .catch((err) => console.error('Failed to load vehicles:', err));
  }, [firebaseUser]);

  const handleQuickAddVehicle = async () => {
    if (!firebaseUser) return;
    if (!newVehicle.brand || !newVehicle.model || !newVehicle.registrationNumber) {
      setError('Enter brand, model, and registration number to add vehicle.');
      return;
    }
    const id = `veh_${Date.now().toString(36)}`;
    const payload: Vehicle = {
      vehicleId: id,
      ownerId: firebaseUser.uid,
      vehicleType: newVehicle.vehicleType,
      brand: newVehicle.brand,
      model: newVehicle.model,
      registrationNumber: newVehicle.registrationNumber.toUpperCase(),
      colour: newVehicle.colour,
      publicDisplaySettings: {
        allowAnonymousMessages: true,
        allowMaskedCalls: false,
        allowEmergency: true,
      },
      status: 'active',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    try {
      await setDoc(doc(db, 'vehicles', id), payload);
      setVehicles((prev) => [payload, ...prev]);
      setVehicleId(id);
      setShowQuickAdd(false);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to save vehicle.');
    }
  };

  const handleActivate = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccessMsg('');
    if (!firebaseUser) {
      setError('Please sign in first to activate your sticker.');
      return;
    }
    setSubmitting(true);
    try {
      const idToken = await getIdToken();
      if (!idToken) throw new Error('Session expired. Please sign in again.');
      const res = await apiFetch('/api/tags/activate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          tagInput: tagInput.trim(),
          activationPin: activationPin.trim(),
          vehicleId,
        }),
      });

      if (isJsonResponse(res)) {
        const data = await parseJsonResponse<{
          success?: boolean;
          message?: string;
          error?: string;
        }>(res);
        if (!res.ok) throw new Error(data.error || 'Activation failed');
        setSuccessMsg(
          data.message ||
            'Your CarPing sticker is now active. Anyone scanning this sticker can contact you without seeing your mobile number.'
        );
      } else {
        const directRes = await activatePhysicalTagDirect({
          uid: firebaseUser.uid,
          tagInput: tagInput.trim(),
          activationPin: activationPin.trim(),
          vehicleId,
        });
        setSuccessMsg(directRes.message);
      }
      setActivationPin('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Activation error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <PublicLayout>
      <div className="mx-auto max-w-xl px-4 py-14 sm:px-6">
        <FeatureGate
          flag="physicalStickerActivation"
          title="Physical Sticker Activation"
          description="Physical QR sticker PIN activation is currently turned off by your administrator."
        >
        <div className="rounded-2xl border border-[#E2E8F0] bg-white p-6 sm:p-8">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#FFC900] text-[#0B1D33]">
              <KeyRound className="h-5 w-5" />
            </div>
            <div>
              <h1 className="font-display text-2xl font-extrabold text-[#0B1D33]">
                Activate My Physical Sticker
              </h1>
              <p className="text-xs text-[#64748B]">
                Requires the separate 12-character PIN printed inside your sticker package.
              </p>
            </div>
          </div>

          {!firebaseUser ? (
            <div className="mt-6 rounded-xl border border-[#E2E8F0] bg-[#F5F7FA] p-6 text-center">
              <p className="text-sm font-medium text-[#0B1D33]">
                Sign in or create an account to link this physical QR sticker to your vehicle.
              </p>
              <div className="mt-4 flex justify-center gap-3">
                <Link
                  to="/login?redirect=/activate-tag"
                  className="rounded-xl bg-[#FFC900] px-5 py-2.5 text-sm font-bold text-[#0B1D33]"
                >
                  Sign In
                </Link>
                <Link
                  to="/register"
                  className="rounded-xl border border-[#E2E8F0] bg-white px-5 py-2.5 text-sm font-semibold text-[#0B1D33]"
                >
                  Register
                </Link>
              </div>
            </div>
          ) : successMsg ? (
            <div className="mt-6 rounded-xl border border-emerald-200 bg-emerald-50 p-6">
              <div className="flex items-start gap-3">
                <CheckCircle2 className="h-6 w-6 shrink-0 text-emerald-700" />
                <div>
                  <h2 className="font-display text-lg font-bold text-emerald-950">
                    Sticker Activated!
                  </h2>
                  <p className="mt-1 text-sm text-emerald-900">{successMsg}</p>
                </div>
              </div>
              <div className="mt-5 flex gap-3">
                <Link
                  to="/dashboard/tags"
                  className="rounded-xl bg-[#0B1D33] px-4 py-2.5 text-xs font-bold text-white"
                >
                  View My QR Tags
                </Link>
              </div>
            </div>
          ) : (
            <form onSubmit={handleActivate} className="mt-6 space-y-5">
              {error && (
                <div className="rounded-xl border border-red-200 bg-red-50 p-3.5 text-xs text-red-800">
                  {error}
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-[#0B1D33]">
                  Tag ID or Scanned QR URL
                </label>
                <input
                  type="text"
                  required
                  placeholder="tag_... or paste https://.../scan/..."
                  value={tagInput}
                  onChange={(e) => setTagInput(e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-[#E2E8F0] px-3.5 py-2.5 font-mono-tabular text-sm"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#0B1D33]">
                  12-Character Activation PIN (from sealed card)
                </label>
                <input
                  type="text"
                  required
                  placeholder="XXXX-XXXX-XXXX"
                  value={activationPin}
                  onChange={(e) => setActivationPin(e.target.value.toUpperCase())}
                  className="mt-1.5 w-full rounded-xl border border-[#E2E8F0] px-3.5 py-2.5 font-mono-tabular text-base tracking-widest uppercase"
                />
                <p className="mt-1 text-[11px] text-[#64748B]">
                  Single-use credential. Temporary lockout applies after 5 incorrect attempts.
                </p>
              </div>

              <div>
                <div className="flex items-center justify-between">
                  <label className="block text-xs font-semibold text-[#0B1D33]">
                    Assign to Vehicle
                  </label>
                  <button
                    type="button"
                    onClick={() => setShowQuickAdd((v) => !v)}
                    className="inline-flex items-center gap-1 text-xs font-semibold text-[#168B8B] hover:underline"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Add New Vehicle
                  </button>
                </div>

                {vehicles.length > 0 && !showQuickAdd ? (
                  <select
                    required
                    value={vehicleId}
                    onChange={(e) => setVehicleId(e.target.value)}
                    className="mt-1.5 w-full rounded-xl border border-[#E2E8F0] px-3.5 py-2.5 text-sm"
                  >
                    {vehicles.map((v) => (
                      <option key={v.vehicleId} value={v.vehicleId}>
                        {v.brand} {v.model} ({v.registrationNumber})
                      </option>
                    ))}
                  </select>
                ) : (
                  <div className="mt-2 space-y-3 rounded-xl border border-[#E2E8F0] bg-[#F5F7FA] p-4">
                    <div className="grid grid-cols-2 gap-3">
                      <select
                        value={newVehicle.vehicleType}
                        onChange={(e) =>
                          setNewVehicle({
                            ...newVehicle,
                            vehicleType: e.target.value as VehicleType,
                          })
                        }
                        className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-sm"
                      >
                        <option value="car">Car</option>
                        <option value="bike">Bike</option>
                        <option value="scooter">Scooter</option>
                        <option value="ev">EV</option>
                      </select>
                      <input
                        type="text"
                        placeholder="MH 01 AB 1234"
                        value={newVehicle.registrationNumber}
                        onChange={(e) =>
                          setNewVehicle({
                            ...newVehicle,
                            registrationNumber: e.target.value,
                          })
                        }
                        className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 font-mono-tabular text-sm"
                      />
                      <input
                        type="text"
                        placeholder="Brand (e.g. Maruti)"
                        value={newVehicle.brand}
                        onChange={(e) =>
                          setNewVehicle({ ...newVehicle, brand: e.target.value })
                        }
                        className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-sm"
                      />
                      <input
                        type="text"
                        placeholder="Model (e.g. Swift)"
                        value={newVehicle.model}
                        onChange={(e) =>
                          setNewVehicle({ ...newVehicle, model: e.target.value })
                        }
                        className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-sm"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={handleQuickAddVehicle}
                      className="rounded-lg bg-[#0B1D33] px-4 py-2 text-xs font-bold text-white"
                    >
                      Save Vehicle & Select
                    </button>
                  </div>
                )}
              </div>

              <div className="flex items-center gap-2 text-xs text-[#64748B]">
                <ShieldCheck className="h-4 w-4 shrink-0 text-[#168B8B]" />
                <span>PIN is verified server-side and immediately invalidated upon activation.</span>
              </div>

              <button
                type="submit"
                disabled={submitting || !vehicleId}
                className="w-full rounded-xl bg-[#FFC900] px-5 py-3.5 text-sm font-extrabold text-[#0B1D33] hover:bg-[#eab800] disabled:opacity-50"
              >
                {submitting ? 'Verifying PIN & Activating...' : 'Activate CarPing Sticker'}
              </button>
            </form>
          )}
        </div>
        </FeatureGate>
      </div>
    </PublicLayout>
  );
}
