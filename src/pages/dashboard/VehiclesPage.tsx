import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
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
import {
  Car,
  Plus,
  QrCode,
  PhoneOff,
  PhoneCall,
  Trash2,
  CreditCard,
  Clock,
  CheckCircle2,
  AlertCircle,
  ExternalLink,
} from 'lucide-react';
import { DashboardLayout } from '../../layouts/DashboardLayout.tsx';
import { useAuth } from '../../contexts/AuthContext.tsx';
import { db, handleFirestoreError, OperationType } from '../../services/firebase.ts';
import {
  computeDigitalEntitlement,
  deleteVehicleDirect,
  formatTimestampDisplay,
  isJsonResponse,
  toEpochMillis,
} from '../../services/tagFallback.ts';
import { apiFetch, parseJsonResponse } from '../../services/apiClient.ts';
import { DigitalQrPayModal } from '../../components/PaymentGatewayCheckout.tsx';
import { useFeatureFlags } from '../../contexts/FeatureFlagsContext.tsx';
import type { OrderRecord, QrTag, Vehicle, VehicleType } from '../../types/index.ts';

const physicalTagStatusLabels: Record<QrTag['status'], string> = {
  reserved: 'Reserved',
  pending_activation: 'Pending Activation',
  active: 'Active',
  temporarily_disabled: 'Paused',
  suspended: 'Suspended',
  lost: 'Lost',
  revoked: 'Revoked',
  transferred: 'Transferred',
};

export function VehiclesPage() {
  const { firebaseUser, profile, getIdToken } = useAuth();
  const { isEnabled } = useFeatureFlags();
  const digitalQrEnabled = isEnabled('digitalQrGeneration');
  const maskedCallingEnabled = isEnabled('maskedCalling');
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [tags, setTags] = useState<QrTag[]>([]);
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [generateQrOnCreate, setGenerateQrOnCreate] = useState(false);
  const [savingVehicle, setSavingVehicle] = useState(false);
  const [busyId, setBusyId] = useState('');
  const [payingTagId, setPayingTagId] = useState('');
  const [payModalTagId, setPayModalTagId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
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
    const u1 = onSnapshot(
      query(collection(db, 'vehicles'), where('ownerId', '==', firebaseUser.uid)),
      (snap) => {
        const list = snap.docs.map((d) => d.data() as Vehicle);
        list.sort((a, b) => toEpochMillis(b.createdAt) - toEpochMillis(a.createdAt));
        setVehicles(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'vehicles')
    );
    const u2 = onSnapshot(
      query(collection(db, 'qrTags'), where('ownerId', '==', firebaseUser.uid)),
      (snap) => setTags(snap.docs.map((d) => d.data() as QrTag)),
      (err) => handleFirestoreError(err, OperationType.LIST, 'qrTags')
    );
    const u3 = onSnapshot(
      query(collection(db, 'orders'), where('userId', '==', firebaseUser.uid)),
      (snap) => setOrders(snap.docs.map((d) => d.data() as OrderRecord)),
      (err) => handleFirestoreError(err, OperationType.LIST, 'orders')
    );
    return () => {
      u1();
      u2();
      u3();
    };
  }, [firebaseUser]);

  const entitlement = useMemo(
    () => computeDigitalEntitlement(tags, orders),
    [tags, orders]
  );

  const blockingUnpaidTag =
    entitlement.unpaidDigitalTags.length > 0 &&
    !entitlement.availablePaidOrderId &&
    !entitlement.unassignedPaidTag
      ? entitlement.unpaidDigitalTags[0]
      : null;

  const hasPaidCredit = Boolean(
    entitlement.availablePaidOrderId || entitlement.unassignedPaidTag
  );

  const generateDigitalForVehicle = async (vehicle: Vehicle) => {
    if (!firebaseUser) return null;
    const idToken = await getIdToken();
    if (!idToken) throw new Error('Please sign in again.');

    const res = await apiFetch('/api/tags/generate-digital', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ vehicleId: vehicle.vehicleId }),
    });

    const data = await parseJsonResponse<{
      error?: string;
      tagId?: string;
      status?: string;
      paymentStatus?: string;
    }>(res);
    if (!res.ok) throw new Error(data.error || 'Could not generate Digital QR');
    if (!data.tagId) throw new Error('The backend did not return a Digital QR tag ID.');
    return {
      tagId: data.tagId,
      status: data.status || 'temporarily_disabled',
      paymentStatus: data.paymentStatus || 'pending',
    };
  };

  const handleAddVehicle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser) return;
    setError('');
    setNotice('');
    setSavingVehicle(true);
    const vehicleId = `veh_${Date.now().toString(36)}`;
    const cleanVehicle: Vehicle = {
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
    };

    try {
      await setDoc(doc(db, 'vehicles', vehicleId), {
        ...cleanVehicle,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      let qrMessage = '';
      if (generateQrOnCreate && !blockingUnpaidTag) {
        try {
          const qrRes = await generateDigitalForVehicle(cleanVehicle);
          if (qrRes) {
            qrMessage =
              qrRes.paymentStatus === 'paid' && qrRes.status === 'active'
                ? ` Digital QR (${qrRes.tagId}) is Active using your paid plan.`
                : ` Digital QR (${qrRes.tagId}) was generated in Disabled state — complete ₹149 payment to activate scanning.`;
          }
        } catch (qrErr) {
          setError(
            `Vehicle saved, but Digital QR was not created: ${
              qrErr instanceof Error ? qrErr.message : 'Error'
            }`
          );
        }
      }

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
      setGenerateQrOnCreate(false);
      setShowForm(false);
      setNotice(
        `Added ${cleanVehicle.brand} ${cleanVehicle.model} (${cleanVehicle.registrationNumber}).${qrMessage}`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save vehicle');
    } finally {
      setSavingVehicle(false);
    }
  };

  const handleGenerateDigitalQr = async (vehicle: Vehicle) => {
    if (!firebaseUser) return;
    setBusyId(vehicle.vehicleId);
    setError('');
    setNotice('');
    try {
      const qrRes = await generateDigitalForVehicle(vehicle);
      if (qrRes) {
        setNotice(
          qrRes.paymentStatus === 'paid' && qrRes.status === 'active'
            ? `Digital QR (${qrRes.tagId}) for ${vehicle.brand} ${vehicle.model} is Active and ready to scan.`
            : `Digital QR (${qrRes.tagId}) generated for ${vehicle.brand} ${vehicle.model}, but remains Inactive/Disabled until ₹149 payment is confirmed.`
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'QR generation failed');
    } finally {
      setBusyId('');
    }
  };

  const handlePayAndActivateTag = (tag: QrTag) => {
    if (!firebaseUser) return;
    setError('');
    setNotice('');
    setPayModalTagId(tag.tagId);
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

  const handleDeleteVehicle = async (vehicle: Vehicle) => {
    if (!firebaseUser) return;
    setDeletingId(vehicle.vehicleId);
    setError('');
    setNotice('');
    try {
      const idToken = await getIdToken();
      if (idToken) {
        const res = await apiFetch(`/api/vehicles/${encodeURIComponent(vehicle.vehicleId)}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${idToken}` },
        });
        if (isJsonResponse(res)) {
          const data = await parseJsonResponse<{
            error?: string;
            revokedTags?: number;
            deletedTags?: number;
          }>(res);
          if (!res.ok) throw new Error(data.error || 'Failed to delete vehicle');
          setConfirmDeleteId(null);
          const extra =
            data.revokedTags && data.revokedTags > 0
              ? ` (${data.revokedTags} linked QR tag(s) were automatically revoked)`
              : '';
          setNotice(`Deleted ${vehicle.brand} ${vehicle.model}${extra}.`);
          return;
        }
      }

      const result = await deleteVehicleDirect(firebaseUser.uid, vehicle.vehicleId);
      setConfirmDeleteId(null);
      const extra =
        result.revokedTags > 0
          ? ` (${result.revokedTags} linked QR tag(s) were automatically revoked)`
          : '';
      setNotice(`Deleted ${vehicle.brand} ${vehicle.model}${extra}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete vehicle');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <DashboardLayout title="My Vehicles" breadcrumb="Dashboard / My Vehicles">
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <p className="text-sm text-[#64748B]">
            Add your vehicles and link one Digital QR tag per vehicle. Digital QR activation requires confirmed payment.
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

        {blockingUnpaidTag && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950">
            <div className="flex items-start gap-2.5">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
              <div>
                <p className="font-bold">
                  Unpaid Digital QR Tag Pending Payment ({blockingUnpaidTag.tagId})
                </p>
                <p className="mt-0.5 text-amber-900">
                  Your Digital QR is currently disabled and cannot be scanned. Complete the ₹149 payment to activate it before generating another Digital QR.
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={payingTagId === blockingUnpaidTag.tagId}
              onClick={() => void handlePayAndActivateTag(blockingUnpaidTag)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B1D33] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#07182B] disabled:opacity-60"
            >
              <CreditCard className="h-3.5 w-3.5 text-[#FFC900]" />
              {payingTagId === blockingUnpaidTag.tagId ? 'Processing...' : 'Pay ₹149 & Activate'}
            </button>
          </div>
        )}

        {notice && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs font-medium text-emerald-900">
            {notice}
          </div>
        )}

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

            {digitalQrEnabled && (
              <div className="rounded-xl border border-[#E2E8F0] bg-[#F5F7FA] p-4">
                <label className="flex items-start gap-3 cursor-pointer">
                  <input
                    type="checkbox"
                    disabled={Boolean(blockingUnpaidTag)}
                    checked={generateQrOnCreate && !blockingUnpaidTag}
                    onChange={(e) => setGenerateQrOnCreate(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-[#CBD5E1]"
                  />
                  <div className="text-xs">
                    <span className="font-bold text-[#0B1D33]">
                      Generate Digital QR tag for this vehicle
                    </span>
                    <p className="mt-0.5 text-[#64748B]">
                      {blockingUnpaidTag
                        ? `Disabled until your pending Digital QR (${blockingUnpaidTag.tagId}) payment is completed.`
                        : hasPaidCredit
                          ? 'Your existing paid Digital QR credit will activate this QR immediately.'
                          : 'Creates 1 Digital QR tag for this vehicle in disabled state until ₹149 payment is confirmed.'}
                    </p>
                  </div>
                </label>
              </div>
            )}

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
                disabled={savingVehicle}
                className="rounded-xl bg-[#0B1D33] px-5 py-2 text-xs font-bold text-white disabled:opacity-60"
              >
                {savingVehicle ? 'Saving...' : 'Save Vehicle'}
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
              const vehicleTags = tags.filter(
                (t) => t.vehicleId === v.vehicleId && t.status !== 'revoked'
              );
              const physicalTags = tags.filter(
                (t) =>
                  t.vehicleId === v.vehicleId &&
                  (t.tagType === 'physical_car' || t.tagType === 'physical_bike')
              );
              const digitalTag = vehicleTags.find((t) => t.tagType === 'digital');
              const digitalPaid = digitalTag ? entitlement.isTagPaid(digitalTag) : false;
              const activeLinkedTags = vehicleTags.length;
              const confirmingDelete = confirmDeleteId === v.vehicleId;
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
                    <p className="mt-2 inline-flex items-center gap-1 text-[11px] text-[#64748B]">
                      <Clock className="h-3 w-3" />
                      Added: {formatTimestampDisplay(v.createdAt)}
                    </p>

                    {digitalTag && (
                      <div
                        className={`mt-3 rounded-xl border p-3 text-xs ${
                          digitalPaid && digitalTag.status === 'active'
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                            : digitalPaid
                              ? 'border-slate-200 bg-slate-50 text-[#0B1D33]'
                              : 'border-amber-200 bg-amber-50 text-amber-950'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono-tabular font-bold">
                            {digitalTag.tagId}
                          </span>
                          {digitalPaid && digitalTag.status === 'active' ? (
                            <span className="inline-flex items-center gap-1 font-semibold">
                              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-700" />
                              Active
                            </span>
                          ) : digitalPaid ? (
                            <span className="inline-flex items-center gap-1 font-semibold">
                              Paused (Paid)
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={payingTagId === digitalTag.tagId}
                              onClick={() => void handlePayAndActivateTag(digitalTag)}
                              className="inline-flex cursor-pointer items-center gap-1 rounded-md bg-amber-200/80 px-2 py-0.5 font-bold text-amber-950 hover:bg-amber-300/80 disabled:opacity-60"
                              title="Click to complete ₹149 payment and activate"
                            >
                              <CreditCard className="h-3 w-3" />
                              {payingTagId === digitalTag.tagId
                                ? 'Processing...'
                                : 'Payment Pending · Pay'}
                            </button>
                          )}
                        </div>
                        <p className="mt-1 text-[11px] opacity-85">
                          QR Generated: {formatTimestampDisplay(digitalTag.createdAt)}
                        </p>
                      </div>
                    )}

                    {physicalTags.length > 0 && (
                      <div className="mt-3 space-y-2" aria-label="Physical tags">
                        {physicalTags.map((tag) => (
                          <div
                            key={tag.tagId}
                            className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-3 text-xs"
                          >
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div>
                                <p className="font-semibold text-[#0B1D33]">
                                  {tag.tagType === 'physical_car'
                                    ? 'Physical Car Tag'
                                    : 'Physical Bike Tag'}
                                </p>
                                <p className="mt-1 break-all font-mono-tabular text-[11px] text-[#64748B]">
                                  {tag.tagId}
                                </p>
                              </div>
                              <span
                                className={`inline-flex items-center rounded-lg border px-2.5 py-1 text-[11px] font-bold ${
                                  tag.status === 'active'
                                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                                    : tag.status === 'revoked' ||
                                        tag.status === 'lost' ||
                                        tag.status === 'suspended'
                                      ? 'border-red-200 bg-red-50 text-red-800'
                                      : tag.status === 'pending_activation'
                                        ? 'border-amber-200 bg-amber-50 text-amber-900'
                                        : 'border-slate-200 bg-slate-50 text-[#0B1D33]'
                                }`}
                              >
                                {physicalTagStatusLabels[tag.status]}
                              </span>
                            </div>
                            {Boolean(tag.activatedAt) && (
                              <p className="mt-2 flex items-center gap-1.5 text-[11px] text-[#64748B]">
                                <Clock className="h-3 w-3" />
                                Activated: {formatTimestampDisplay(tag.activatedAt)}
                              </p>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="mt-5 border-t border-[#E2E8F0] pt-4 space-y-3">
                    <div className="flex flex-wrap items-center gap-2">
                      {!digitalTag ? (
                        digitalQrEnabled ? (
                          <button
                            type="button"
                            disabled={busyId === v.vehicleId || Boolean(blockingUnpaidTag)}
                            title={
                              blockingUnpaidTag
                                ? `Pay for pending Digital QR (${blockingUnpaidTag.tagId}) first`
                                : 'Generate 1 Digital QR tag for this vehicle'
                            }
                            onClick={() => void handleGenerateDigitalQr(v)}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-[#FFC900] px-3 py-2 text-xs font-bold text-[#0B1D33] hover:bg-[#eab800] disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <QrCode className="h-3.5 w-3.5" />
                            {busyId === v.vehicleId ? 'Generating...' : 'Generate Digital QR'}
                          </button>
                        ) : null
                      ) : !digitalPaid ? (
                        <button
                          type="button"
                          disabled={payingTagId === digitalTag.tagId}
                          onClick={() => void handlePayAndActivateTag(digitalTag)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B1D33] px-3 py-2 text-xs font-bold text-white hover:bg-[#07182B] disabled:opacity-60"
                        >
                          <CreditCard className="h-3.5 w-3.5 text-[#FFC900]" />
                          {payingTagId === digitalTag.tagId
                            ? 'Processing...'
                            : 'Pay ₹149 & Activate'}
                        </button>
                      ) : (
                        <Link
                          to="/dashboard/tags"
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-[#F5F7FA] px-3 py-2 text-xs font-semibold text-[#0B1D33] hover:bg-slate-200/70"
                        >
                          <ExternalLink className="h-3.5 w-3.5 text-[#168B8B]" />
                          Manage Digital QR
                        </Link>
                      )}

                      {maskedCallingEnabled && (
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
                      )}
                      {!confirmingDelete && (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(v.vehicleId)}
                          className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-50"
                          aria-label={`Delete ${v.brand} ${v.model}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Delete
                        </button>
                      )}
                    </div>

                    {confirmingDelete && (
                      <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-900 space-y-2">
                        <p className="font-semibold">
                          Delete {v.brand} {v.model} ({v.registrationNumber})?
                        </p>
                        {activeLinkedTags > 0 && (
                          <p className="text-[11px] text-red-800">
                            {activeLinkedTags} linked active/paused QR tag(s) will be automatically revoked.
                          </p>
                        )}
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={deletingId === v.vehicleId}
                            onClick={() => void handleDeleteVehicle(v)}
                            className="rounded-lg bg-red-700 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-red-800 disabled:opacity-60"
                          >
                            {deletingId === v.vehicleId ? 'Deleting...' : 'Confirm Delete'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="rounded-lg border border-red-200 bg-white px-3 py-1.5 text-[11px] font-semibold text-[#0B1D33]"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {payModalTagId && (
        <DigitalQrPayModal
          tagId={payModalTagId}
          userEmail={firebaseUser?.email}
          userName={profile?.fullName || firebaseUser?.displayName}
          getIdToken={getIdToken}
          onPaid={(res) => {
            const paidTagId = payModalTagId;
            setPayModalTagId(null);
            setPayingTagId('');
            setNotice(
              `Payment confirmed (Invoice ${res.invoiceNumber})! Digital QR ${paidTagId} is paid. Check its status in Tags; attach a vehicle if it is still pending activation.`
            );
          }}
          onClose={() => {
            setPayModalTagId(null);
            setPayingTagId('');
          }}
        />
      )}
    </DashboardLayout>
  );
}
