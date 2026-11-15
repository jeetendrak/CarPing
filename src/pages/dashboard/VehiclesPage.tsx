import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  collection,
  query,
  where,
  onSnapshot,
  doc,
  setDoc,
  updateDoc,
  serverTimestamp,
} from 'firebase/firestore';
import { Car, Plus, QrCode, PhoneOff, PhoneCall } from 'lucide-react';
import { DashboardLayout } from '../../layouts/DashboardLayout.tsx';
import { useAuth } from '../../contexts/AuthContext.tsx';
import { db, handleFirestoreError, OperationType } from '../../services/firebase.ts';
import { createDigitalTagDirect, isJsonResponse } from '../../services/tagFallback.ts';
import type { Vehicle, VehicleType } from '../../types/index.ts';

export function VehiclesPage() {
  const { firebaseUser, getIdToken } = useAuth();
  const navigate = useNavigate();
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');

  const [form, setForm] = useState({
    vehicleType: 'car' as VehicleType,
    brand: '',
    model: '',
    registrationNumber: '',
    colour: '',
    description: '',
    parkingLocation: '',
    parkingSlot: '',
    allowMaskedCalls: false,
  });

  useEffect(() => {
    if (!firebaseUser) return;
    const unsub = onSnapshot(
      query(collection(db, 'vehicles'), where('ownerId', '==', firebaseUser.uid)),
      (snap) => setVehicles(snap.docs.map((d) => d.data() as Vehicle)),
      (err) => handleFirestoreError(err, OperationType.LIST, 'vehicles')
    );
    return () => unsub();
  }, [firebaseUser]);

  const handleAddVehicle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) return;
    setError('');
    const vehicleId = `veh_${Date.now().toString(36)}`;
    try {
      await setDoc(doc(db, 'vehicles', vehicleId), {
        vehicleId,
        ownerId: firebaseUser.uid,
        vehicleType: form.vehicleType,
        brand: form.brand.trim(),
        model: form.model.trim(),
        registrationNumber: form.registrationNumber.trim().toUpperCase(),
        colour: form.colour.trim(),
        description: form.description.trim(),
        parkingLocation: form.parkingLocation.trim(),
        parkingSlot: form.parkingSlot.trim(),
        publicDisplaySettings: {
          allowAnonymousMessages: true,
          allowMaskedCalls: form.allowMaskedCalls,
          allowEmergency: true,
        },
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setForm({
        vehicleType: 'car',
        brand: '',
        model: '',
        registrationNumber: '',
        colour: '',
        description: '',
        parkingLocation: '',
        parkingSlot: '',
        allowMaskedCalls: false,
      });
      setShowForm(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save vehicle');
    }
  };

  const handleGenerateDigitalQr = async (vehicle: Vehicle) => {
    if (!firebaseUser) return;
    setBusyId(vehicle.vehicleId);
    setError('');
    try {
      const idToken = await getIdToken();
      if (!idToken) throw new Error('Please sign in again.');
      const res = await fetch('/api/tags/generate-digital', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ vehicleId: vehicle.vehicleId }),
      });
      if (isJsonResponse(res)) {
        const data = (await res.json()) as { error?: string };
        if (!res.ok) throw new Error(data.error || 'Could not generate QR');
        navigate('/dashboard/tags');
        return;
      }

      // Static host fallback
      await createDigitalTagDirect(firebaseUser.uid, vehicle);
      navigate('/dashboard/tags');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'QR generation failed');
    } finally {
      setBusyId('');
    }
  };

  const toggleCalls = async (v: Vehicle) => {
    const nextCalls = !(v.publicDisplaySettings?.allowMaskedCalls === true);
    try {
      await updateDoc(doc(db, 'vehicles', v.vehicleId), {
        publicDisplaySettings: {
          allowAnonymousMessages: v.publicDisplaySettings?.allowAnonymousMessages !== false,
          allowMaskedCalls: nextCalls,
          allowEmergency: v.publicDisplaySettings?.allowEmergency !== false,
        },
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, `vehicles/${v.vehicleId}`);
    }
  };

  return (
    <DashboardLayout title="My Vehicles" breadcrumb="Dashboard / My Vehicles">
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <p className="text-sm text-[#64748B]">
            Manage multiple cars, bikes, scooters, and family vehicles under one account.
          </p>
          <button
            type="button"
            onClick={() => setShowForm((v) => !v)}
            className="inline-flex items-center gap-2 rounded-xl bg-[#FFC900] px-4 py-2.5 text-xs font-bold text-[#0B1D33] hover:bg-[#eab800]"
          >
            <Plus className="h-4 w-4" />
            {showForm ? 'Close Form' : 'Add Vehicle'}
          </button>
        </div>

        {error && (
          <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">
            {error}
          </div>
        )}

        {showForm && (
          <form
            onSubmit={handleAddVehicle}
            className="rounded-2xl border border-[#E2E8F0] bg-white p-6 space-y-4"
          >
            <h2 className="font-display text-base font-bold text-[#0B1D33]">
              Register Vehicle
            </h2>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div>
                <label className="block text-xs font-semibold">Vehicle Type</label>
                <select
                  value={form.vehicleType}
                  onChange={(e) =>
                    setForm({ ...form, vehicleType: e.target.value as VehicleType })
                  }
                  className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                >
                  <option value="car">Car</option>
                  <option value="bike">Bike</option>
                  <option value="scooter">Scooter</option>
                  <option value="ev">Electric Vehicle</option>
                  <option value="commercial">Commercial</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold">Brand</label>
                <input
                  type="text"
                  required
                  placeholder="Tata / Hyundai / Honda"
                  value={form.brand}
                  onChange={(e) => setForm({ ...form, brand: e.target.value })}
                  className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold">Model</label>
                <input
                  type="text"
                  required
                  placeholder="Nexon / i20 / Activa"
                  value={form.model}
                  onChange={(e) => setForm({ ...form, model: e.target.value })}
                  className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold">Registration Number (Private)</label>
                <input
                  type="text"
                  required
                  placeholder="MH 12 AB 1234"
                  value={form.registrationNumber}
                  onChange={(e) =>
                    setForm({ ...form, registrationNumber: e.target.value })
                  }
                  className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 font-mono-tabular text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold">Colour</label>
                <input
                  type="text"
                  placeholder="Silver / White"
                  value={form.colour}
                  onChange={(e) => setForm({ ...form, colour: e.target.value })}
                  className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold">Parking Slot (Optional)</label>
                <input
                  type="text"
                  placeholder="B1-14"
                  value={form.parkingSlot}
                  onChange={(e) => setForm({ ...form, parkingSlot: e.target.value })}
                  className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                />
              </div>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <input
                type="text"
                placeholder="Parking Location / Society (Optional)"
                value={form.parkingLocation}
                onChange={(e) => setForm({ ...form, parkingLocation: e.target.value })}
                className="rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
              />
              <input
                type="text"
                placeholder="Public description (e.g. Silver SUV)"
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                className="rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="rounded-xl border border-[#E2E8F0] px-4 py-2 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="rounded-xl bg-[#0B1D33] px-5 py-2 text-xs font-bold text-white"
              >
                Save Vehicle
              </button>
            </div>
          </form>
        )}

        {vehicles.length === 0 ? (
          <div className="rounded-2xl border border-[#E2E8F0] bg-white p-10 text-center">
            <Car className="mx-auto h-8 w-8 text-[#64748B]" />
            <p className="mt-3 font-display text-base font-bold text-[#0B1D33]">
              No vehicles registered yet
            </p>
            <p className="mt-1 text-xs text-[#64748B]">
              Add your car, bike, or scooter to generate a digital QR tag or activate a physical sticker.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-5 md:grid-cols-2 lg:grid-cols-3">
            {vehicles.map((v) => {
              const callsOn = v.publicDisplaySettings?.allowMaskedCalls === true;
              return (
                <div
                  key={v.vehicleId}
                  className="flex flex-col justify-between rounded-2xl border border-[#E2E8F0] bg-white p-5"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-xs font-semibold uppercase tracking-wide text-[#168B8B]">
                          {v.vehicleType} · {v.status}
                        </p>
                        <h3 className="mt-1 font-display text-lg font-bold text-[#0B1D33]">
                          {v.brand} {v.model}
                        </h3>
                      </div>
                      <span className="font-mono-tabular text-xs font-bold text-[#0B1D33]">
                        {v.registrationNumber}
                      </span>
                    </div>
                    <p className="mt-2 text-xs text-[#64748B]">
                      {[v.colour, v.parkingLocation, v.parkingSlot]
                        .filter(Boolean)
                        .join(' · ') || 'No parking location specified'}
                    </p>
                  </div>

                  <div className="mt-5 flex flex-wrap items-center gap-2 border-t border-[#E2E8F0] pt-4">
                    <button
                      type="button"
                      disabled={busyId === v.vehicleId}
                      onClick={() => handleGenerateDigitalQr(v)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#FFC900] px-3 py-2 text-xs font-bold text-[#0B1D33] hover:bg-[#eab800]"
                    >
                      <QrCode className="h-3.5 w-3.5" />
                      {busyId === v.vehicleId ? 'Generating...' : 'Generate Digital QR'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void toggleCalls(v)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] px-3 py-2 text-xs font-semibold text-[#0B1D33]"
                    >
                      {callsOn ? (
                        <>
                          <PhoneCall className="h-3.5 w-3.5 text-[#168B8B]" />
                          Calls On
                        </>
                      ) : (
                        <>
                          <PhoneOff className="h-3.5 w-3.5 text-[#64748B]" />
                          Calls Off
                        </>
                      )}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </DashboardLayout>
  );
}
