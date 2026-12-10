import React, { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  collection,
  doc,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  where,
} from 'firebase/firestore';
import {
  QrCode,
  ExternalLink,
  Pause,
  Play,
  Ban,
  Copy,
  Check,
  X,
  Trash2,
  Clock,
  CreditCard,
  Car,
  Plus,
  AlertCircle,
  CheckCircle2,
  RotateCcw,
} from 'lucide-react';
import { DashboardLayout } from '../../layouts/DashboardLayout.tsx';
import { useAuth } from '../../contexts/AuthContext.tsx';
import { db, handleFirestoreError, OperationType } from '../../services/firebase.ts';
import {
  attachVehicleToTagDirect,
  computeDigitalEntitlement,
  createDigitalTagDirect,
  deleteRevokedTagDirect,
  formatTimestampDisplay,
  isJsonResponse,
  restoreRevokedTagDirect,
  toEpochMillis,
  updateTagStatusDirect,
} from '../../services/tagFallback.ts';
import { apiFetch, parseJsonResponse } from '../../services/apiClient.ts';
import { DigitalQrPayModal } from '../../components/PaymentGatewayCheckout.tsx';
import { useFeatureFlags } from '../../contexts/FeatureFlagsContext.tsx';
import type { OrderRecord, QrTag, TagStatus, Vehicle, VehicleType } from '../../types/index.ts';
import { QrSticker } from '../../components/QrSticker.tsx';

export function TagsPage() {
  const { firebaseUser, profile, getIdToken } = useAuth();
  const { isEnabled } = useFeatureFlags();
  const digitalQrEnabled = isEnabled('digitalQrGeneration');
  const physicalActivationEnabled = isEnabled('physicalStickerActivation');
  const [tags, setTags] = useState<QrTag[]>([]);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [vehiclesLoaded, setVehiclesLoaded] = useState(false);
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [selectedTag, setSelectedTag] = useState<QrTag | null>(null);
  const [attachTargetTag, setAttachTargetTag] = useState<QrTag | null>(null);
  const [attachMode, setAttachMode] = useState<'existing' | 'new'>('existing');
  const [selectedVehicleId, setSelectedVehicleId] = useState('');
  const [attaching, setAttaching] = useState(false);

  const [newVehicleForm, setNewVehicleForm] = useState({
    vehicleType: 'car' as VehicleType,
    brand: '',
    model: '',
    registrationNumber: '',
    colour: '',
    parkingLocation: '',
    parkingSlot: '',
  });

  const [generatingDigital, setGeneratingDigital] = useState(false);
  const [payingTagId, setPayingTagId] = useState('');
  const [payModalTag, setPayModalTag] = useState<QrTag | null>(null);
  const [busyTag, setBusyTag] = useState('');
  const [confirmRevokeTagId, setConfirmRevokeTagId] = useState<string | null>(null);
  const [confirmDeleteTagId, setConfirmDeleteTagId] = useState<string | null>(null);
  const [clearingRevoked, setClearingRevoked] = useState(false);
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'revoked'>('all');
  const [copiedId, setCopiedId] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (!firebaseUser) return;
    const u1 = onSnapshot(
      query(collection(db, 'qrTags'), where('ownerId', '==', firebaseUser.uid)),
      (snap) => {
        const list = snap.docs.map((d) => d.data() as QrTag);
        list.sort((a, b) => toEpochMillis(b.createdAt) - toEpochMillis(a.createdAt));
        setTags(list);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'qrTags')
    );
    const u2 = onSnapshot(
      query(collection(db, 'vehicles'), where('ownerId', '==', firebaseUser.uid)),
      (snap) => {
        const list = snap.docs.map((d) => d.data() as Vehicle);
        list.sort((a, b) => toEpochMillis(b.createdAt) - toEpochMillis(a.createdAt));
        setVehicles(list);
        setVehiclesLoaded(true);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'vehicles')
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

  useEffect(() => {
    if (!selectedTag && !attachTargetTag) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (selectedTag) setSelectedTag(null);
        if (attachTargetTag) setAttachTargetTag(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedTag, attachTargetTag]);

  const activeSelectedTag = useMemo(
    () =>
      selectedTag
        ? tags.find((t) => t.tagId === selectedTag.tagId) || selectedTag
        : null,
    [selectedTag, tags]
  );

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

  const vehiclesById = useMemo(() => {
    const map = new Map<string, Vehicle>();
    vehicles.forEach((v) => map.set(v.vehicleId, v));
    return map;
  }, [vehicles]);

  const vehiclesWithDigitalTag = useMemo(() => {
    const set = new Set<string>();
    tags.forEach((t) => {
      if (t.tagType === 'digital' && t.status !== 'revoked' && t.vehicleId) {
        set.add(t.vehicleId);
      }
    });
    return set;
  }, [tags]);

  const eligibleVehiclesForAttach = useMemo(() => {
    if (!attachTargetTag) return [];
    if (attachTargetTag.tagType !== 'digital') return vehicles;
    return vehicles.filter((v) => !vehiclesWithDigitalTag.has(v.vehicleId));
  }, [attachTargetTag, vehicles, vehiclesWithDigitalTag]);

  const openAttachModal = (tag: QrTag) => {
    setError('');
    setAttachTargetTag(tag);
    const available =
      tag.tagType === 'digital'
        ? vehicles.filter((v) => !vehiclesWithDigitalTag.has(v.vehicleId))
        : vehicles;
    if (available.length > 0) {
      setAttachMode('existing');
      setSelectedVehicleId(available[0].vehicleId);
    } else {
      setAttachMode('new');
      setSelectedVehicleId('');
    }
  };

  const handleGenerateStandaloneDigitalQr = async () => {
    if (!firebaseUser) return;
    setGeneratingDigital(true);
    setError('');
    setNotice('');
    try {
      const idToken = await getIdToken();
      if (!idToken) throw new Error('Please sign in again.');

      let createdTagId = '';
      let createdPublicToken = '';
      let createdStatus: TagStatus = 'temporarily_disabled';
      let createdPaymentStatus: 'paid' | 'pending' = 'pending';

      const res = await apiFetch('/api/tags/generate-digital', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({}),
      });

      const d = await parseJsonResponse<{
        error?: string;
        tagId?: string;
        publicToken?: string;
        status?: TagStatus;
        paymentStatus?: 'paid' | 'pending';
      }>(res);
      if (!res.ok) throw new Error(d.error || 'Could not generate Digital QR');
      if (!d.tagId || !d.publicToken) {
        throw new Error('The backend did not return the Digital QR details.');
      }
      createdTagId = d.tagId;
      createdPublicToken = d.publicToken;
      createdStatus = d.status || 'temporarily_disabled';
      createdPaymentStatus = d.paymentStatus || 'pending';

      const freshTagObj: QrTag = {
        tagId: createdTagId,
        publicToken: createdPublicToken,
        publicTokenHash: '',
        ownerId: firebaseUser.uid,
        tagType: 'digital',
        status: createdStatus,
        paymentStatus: createdPaymentStatus,
        scanCount: 0,
        createdAt: new Date().toISOString(),
      };

      setNotice(
        createdPaymentStatus === 'paid'
          ? `Digital QR (${createdTagId}) created using your paid plan. Attach a vehicle to activate scanning.`
          : `Digital QR (${createdTagId}) generated in Disabled state (payment pending). Attach a vehicle now or complete ₹149 payment to activate.`
      );
      openAttachModal(freshTagObj);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not generate Digital QR');
    } finally {
      setGeneratingDigital(false);
    }
  };

  const attachVehicleToTag = async (tag: QrTag, vehicle: Vehicle) => {
    if (!firebaseUser) throw new Error('Sign in required.');
    const latestTag = tags.find((t) => t.tagId === tag.tagId) || tag;
    const idToken = await getIdToken();
    if (!idToken) throw new Error('Sign in required.');

    const res = await apiFetch('/api/tags/attach-vehicle', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ tagId: latestTag.tagId, vehicleId: vehicle.vehicleId }),
    });

    const d = await parseJsonResponse<{
      error?: string;
      status?: TagStatus;
      paymentStatus?: 'paid' | 'pending';
    }>(res);
    if (!res.ok) throw new Error(d.error || 'Failed to attach vehicle');
    return {
      status: d.status || 'temporarily_disabled',
      paymentStatus: d.paymentStatus || 'pending',
    };
  };

  const handleConfirmAttachExisting = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!attachTargetTag || !selectedVehicleId) return;
    const vehicle = vehiclesById.get(selectedVehicleId);
    if (!vehicle) return;

    setAttaching(true);
    setError('');
    setNotice('');
    try {
      const result = await attachVehicleToTag(attachTargetTag, vehicle);
      setAttachTargetTag(null);
      setNotice(
        result.status === 'active'
          ? `Attached ${vehicle.brand} ${vehicle.model} (${vehicle.registrationNumber}) to ${attachTargetTag.tagId}. Tag is now Active!`
          : `Attached ${vehicle.brand} ${vehicle.model} (${vehicle.registrationNumber}) to ${attachTargetTag.tagId}. Tag remains Disabled until ₹149 payment is confirmed.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to attach vehicle');
    } finally {
      setAttaching(false);
    }
  };

  const handleCreateAndAttachVehicle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!firebaseUser || !attachTargetTag) return;
    setAttaching(true);
    setError('');
    setNotice('');
    const vehicleId = `veh_${Date.now().toString(36)}`;
    const newVehicle: Vehicle = {
      vehicleId,
      ownerId: firebaseUser.uid,
      vehicleType: newVehicleForm.vehicleType,
      brand: newVehicleForm.brand.trim(),
      model: newVehicleForm.model.trim(),
      registrationNumber: newVehicleForm.registrationNumber.trim().toUpperCase(),
      colour: newVehicleForm.colour.trim(),
      parkingLocation: newVehicleForm.parkingLocation.trim(),
      parkingSlot: newVehicleForm.parkingSlot.trim(),
      publicDisplaySettings: {
        allowAnonymousMessages: true,
        allowMaskedCalls: false,
        allowEmergency: true,
      },
      status: 'active',
    };

    try {
      await setDoc(doc(db, 'vehicles', vehicleId), {
        ...newVehicle,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      const result = await attachVehicleToTag(attachTargetTag, newVehicle);
      setAttachTargetTag(null);
      setNewVehicleForm({
        vehicleType: 'car',
        brand: '',
        model: '',
        registrationNumber: '',
        colour: '',
        parkingLocation: '',
        parkingSlot: '',
      });
      setNotice(
        result.status === 'active'
          ? `Created ${newVehicle.brand} ${newVehicle.model} and activated ${attachTargetTag.tagId}!`
          : `Created ${newVehicle.brand} ${newVehicle.model} and linked it to ${attachTargetTag.tagId}. Complete ₹149 payment to activate scanning.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create and attach vehicle');
    } finally {
      setAttaching(false);
    }
  };

  const restoreRevokedTag = async (
    tag: QrTag
  ): Promise<{
    status: TagStatus;
    vehicleId: string | null;
    isPaid: boolean;
    detachedReason: 'deleted_vehicle' | 'duplicate_vehicle_tag' | null;
  }> => {
    if (!firebaseUser) throw new Error('Sign in required.');
    const idToken = await getIdToken();
    if (!idToken) throw new Error('Sign in required.');

    const res = await apiFetch('/api/tags/status', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${idToken}`,
      },
      body: JSON.stringify({ tagId: tag.tagId, status: 'restore' }),
    });

    if (isJsonResponse(res)) {
      const d = await parseJsonResponse<{
        error?: string;
        status?: TagStatus;
        vehicleId?: string | null;
        isPaid?: boolean;
        detachedReason?: 'deleted_vehicle' | 'duplicate_vehicle_tag' | null;
      }>(res);
      if (!res.ok) throw new Error(d.error || 'Failed to cancel revoke');
      return {
        status: d.status || 'temporarily_disabled',
        vehicleId: d.vehicleId ?? null,
        isPaid: Boolean(d.isPaid),
        detachedReason: d.detachedReason ?? null,
      };
    }

    return restoreRevokedTagDirect(firebaseUser.uid, tag);
  };

  const handleCancelRevoke = async (tag: QrTag) => {
    if (!firebaseUser) return;
    setBusyTag(tag.tagId);
    setError('');
    setNotice('');
    try {
      const restored = await restoreRevokedTag(tag);
      setConfirmDeleteTagId(null);
      if (statusFilter === 'revoked') {
        setStatusFilter('active');
      }

      const detachNote =
        restored.detachedReason === 'deleted_vehicle'
          ? ' Its previous vehicle had been deleted, so it was unlinked.'
          : restored.detachedReason === 'duplicate_vehicle_tag'
            ? ' Its previous vehicle already has another Digital QR tag, so this tag was unlinked.'
            : '';

      if (restored.status === 'active') {
        setNotice(`Revoke cancelled for ${tag.tagId}. Tag is Active again.${detachNote}`);
      } else if (restored.isPaid && !restored.vehicleId) {
        setNotice(
          `Revoke cancelled for ${tag.tagId}.${detachNote} Attach a vehicle to activate scanning.`
        );
      } else {
        setNotice(
          `Revoke cancelled for ${tag.tagId}. Tag restored with Payment Pending — click "Payment Pending" to pay ₹149 and activate.${detachNote}`
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not cancel revoke');
    } finally {
      setBusyTag('');
    }
  };

  const handlePayAndActivate = async (tag: QrTag) => {
    if (!firebaseUser) return;
    setPayingTagId(tag.tagId);
    setError('');
    setNotice('');
    try {
      let effectiveTag = tag;

      if (tag.status === 'revoked') {
        const restored = await restoreRevokedTag(tag);
        if (statusFilter === 'revoked') {
          setStatusFilter('active');
        }
        if (restored.isPaid) {
          if (restored.vehicleId) {
            setNotice(`Revoke cancelled and ${tag.tagId} is already paid and Active!`);
          } else {
            setNotice(
              `Revoke cancelled for ${tag.tagId}. Attach a vehicle now to activate scanning.`
            );
            openAttachModal({
              ...tag,
              vehicleId: undefined,
              status: restored.status,
              paymentStatus: 'paid',
            });
          }
          setPayingTagId('');
          return;
        }
        effectiveTag = {
          ...tag,
          vehicleId: restored.vehicleId || undefined,
          status: restored.status,
        };
      }

      setPayModalTag(effectiveTag);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Payment setup failed');
      setPayingTagId('');
    }
  };

  const updateStatus = async (tag: QrTag, status: TagStatus) => {
    if (!firebaseUser) return;
    setBusyTag(tag.tagId);
    setError('');
    setNotice('');
    try {
      const idToken = await getIdToken();
      if (!idToken) throw new Error('Sign in required.');
      const res = await apiFetch('/api/tags/status', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ tagId: tag.tagId, status }),
      });
      if (isJsonResponse(res)) {
        const d = await parseJsonResponse<{ error?: string }>(res);
        if (!res.ok) throw new Error(d.error || 'Failed to update tag');
        if (status === 'revoked') {
          setConfirmRevokeTagId(null);
          setNotice(
            `Tag ${tag.tagId} has been revoked. If clicked by mistake, switch to the Revoked tab and click "Cancel Revoke".`
          );
        }
        return;
      }

      await updateTagStatusDirect(firebaseUser.uid, tag, status);
      if (status === 'revoked') {
        setConfirmRevokeTagId(null);
        setNotice(
          `Tag ${tag.tagId} has been revoked. If clicked by mistake, switch to the Revoked tab and click "Cancel Revoke".`
        );
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Status update failed');
    } finally {
      setBusyTag('');
    }
  };

  const deleteSingleRevokedTag = async (tag: QrTag) => {
    if (!firebaseUser) return;
    if (tag.status !== 'revoked') {
      setError('Revoke the QR tag before deleting it.');
      return;
    }
    setBusyTag(tag.tagId);
    setError('');
    setNotice('');
    try {
      const idToken = await getIdToken();
      if (idToken) {
        const res = await apiFetch(`/api/tags/${encodeURIComponent(tag.tagId)}`, {
          method: 'DELETE',
          headers: { Authorization: `Bearer ${idToken}` },
        });
        if (isJsonResponse(res)) {
          const d = await parseJsonResponse<{ error?: string }>(res);
          if (!res.ok) throw new Error(d.error || 'Failed to delete revoked QR tag');
          setConfirmDeleteTagId(null);
          if (selectedTag?.tagId === tag.tagId) setSelectedTag(null);
          setNotice(`Permanently deleted revoked QR tag ${tag.tagId}.`);
          return;
        }
      }

      await deleteRevokedTagDirect(firebaseUser.uid, tag);
      setConfirmDeleteTagId(null);
      if (selectedTag?.tagId === tag.tagId) setSelectedTag(null);
      setNotice(`Permanently deleted revoked QR tag ${tag.tagId}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to delete revoked QR tag');
    } finally {
      setBusyTag('');
    }
  };

  const revokedTags = tags.filter((t) => t.status === 'revoked');

  const handleClearAllRevoked = async () => {
    if (!firebaseUser || revokedTags.length === 0) return;
    setClearingRevoked(true);
    setError('');
    setNotice('');
    try {
      const idToken = await getIdToken();
      let deletedCount = 0;
      for (const t of revokedTags) {
        if (idToken) {
          const res = await apiFetch(`/api/tags/${encodeURIComponent(t.tagId)}`, {
            method: 'DELETE',
            headers: { Authorization: `Bearer ${idToken}` },
          });
          if (isJsonResponse(res)) {
            if (!res.ok) {
              const d = await parseJsonResponse<{ error?: string }>(res);
              throw new Error(d.error || `Failed deleting ${t.tagId}`);
            }
            deletedCount++;
            continue;
          }
        }
        await deleteRevokedTagDirect(firebaseUser.uid, t);
        deletedCount++;
      }
      setNotice(`Deleted ${deletedCount} revoked QR tag(s).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed clearing revoked tags');
    } finally {
      setClearingRevoked(false);
    }
  };

  const filteredTags = tags.filter((t) => {
    if (statusFilter === 'revoked') return t.status === 'revoked';
    if (statusFilter === 'active') return t.status !== 'revoked';
    return true;
  });

  const copyScanUrl = (tag: QrTag) => {
    if (!tag.publicToken) return;
    const url = `${window.location.origin}/scan/${tag.publicToken}`;
    void navigator.clipboard.writeText(url);
    setCopiedId(tag.tagId);
    setTimeout(() => setCopiedId(''), 2000);
  };

  return (
    <DashboardLayout title="QR Tags & Printable Stickers" breadcrumb="Dashboard / QR Tags">
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <p className="text-sm text-[#64748B]">
            Generate a Digital QR tag (1 per vehicle, activated upon payment), attach it to a vehicle, or activate a physical sticker PIN.
          </p>
          <div className="flex flex-wrap gap-2">
            {physicalActivationEnabled && (
              <Link
                to="/activate-tag"
                className="rounded-xl border border-[#E2E8F0] bg-white px-4 py-2 text-xs font-semibold text-[#0B1D33] hover:bg-[#F5F7FA]"
              >
                Activate Physical PIN
              </Link>
            )}
            {digitalQrEnabled && (
              <button
                type="button"
                disabled={generatingDigital || Boolean(blockingUnpaidTag)}
                title={
                  blockingUnpaidTag
                    ? `Complete ₹149 payment for ${blockingUnpaidTag.tagId} before generating a new Digital QR.`
                    : 'Generate a new Digital QR tag'
                }
                onClick={() => void handleGenerateStandaloneDigitalQr()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#FFC900] px-4 py-2 text-xs font-bold text-[#0B1D33] hover:bg-[#eab800] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <QrCode className="h-3.5 w-3.5" />
                {generatingDigital ? 'Generating...' : 'Generate Digital QR'}
              </button>
            )}
          </div>
        </div>

        {blockingUnpaidTag && (
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-xs text-amber-950">
            <div className="flex items-start gap-2.5">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
              <div>
                <p className="font-bold">
                  Payment Pending for Digital QR ({blockingUnpaidTag.tagId})
                </p>
                <p className="mt-0.5 text-amber-900">
                  Scanning is disabled until payment is confirmed. Complete ₹149 payment before generating another Digital QR tag.
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={payingTagId === blockingUnpaidTag.tagId}
              onClick={() => void handlePayAndActivate(blockingUnpaidTag)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B1D33] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#07182B] disabled:opacity-60"
            >
              <CreditCard className="h-3.5 w-3.5 text-[#FFC900]" />
              {payingTagId === blockingUnpaidTag.tagId
                ? 'Processing...'
                : 'Pay ₹149 & Activate'}
            </button>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 rounded-xl bg-slate-200/70 p-1 w-fit">
            {[
              { id: 'all', label: `All (${tags.length})` },
              {
                id: 'active',
                label: `Active & Inactive (${tags.filter((t) => t.status !== 'revoked').length})`,
              },
              { id: 'revoked', label: `Revoked (${revokedTags.length})` },
            ].map((tab) => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusFilter(tab.id as 'all' | 'active' | 'revoked')}
                className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition-colors ${
                  statusFilter === tab.id
                    ? 'bg-white text-[#0B1D33] shadow-sm'
                    : 'text-[#64748B] hover:text-[#0B1D33]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {revokedTags.length > 0 && (
            <button
              type="button"
              disabled={clearingRevoked}
              onClick={() => void handleClearAllRevoked()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-bold text-red-700 hover:bg-red-100 disabled:opacity-60"
            >
              <Trash2 className="h-3.5 w-3.5" />
              {clearingRevoked
                ? 'Deleting Revoked...'
                : `Delete All Revoked (${revokedTags.length})`}
            </button>
          )}
        </div>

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

        {filteredTags.length === 0 ? (
          <div className="rounded-2xl border border-[#E2E8F0] bg-white p-10 text-center">
            <QrCode className="mx-auto h-8 w-8 text-[#64748B]" />
            <p className="mt-3 font-display text-base font-bold text-[#0B1D33]">
              {tags.length === 0 ? 'No QR tags found' : 'No QR tags match this filter'}
            </p>
            <p className="mt-1 text-xs text-[#64748B]">
              {tags.length === 0
                ? 'Click "Generate Digital QR" above to create a digital QR tag and attach it to any vehicle, or activate a physical sticker PIN.'
                : 'Switch tabs above to view other QR tags.'}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {filteredTags.map((tag) => {
              const isRevoked = tag.status === 'revoked';
              const isDigital = tag.tagType === 'digital';
              const isPaid = !isDigital || entitlement.isTagPaid(tag);
              const linkedVehicle = tag.vehicleId
                ? vehiclesById.get(tag.vehicleId)
                : undefined;
              const hasValidVehicle = Boolean(linkedVehicle);
              const confirmingDelete = confirmDeleteTagId === tag.tagId;
              const confirmingRevoke = confirmRevokeTagId === tag.tagId;
              const canResume =
                tag.status === 'temporarily_disabled' &&
                (!isDigital || isPaid) &&
                hasValidVehicle;

              let statusLabel = tag.status.replace(/_/g, ' ');
              if (isDigital && !isPaid && !isRevoked) {
                statusLabel = 'Disabled (Payment Pending)';
              } else if (tag.status === 'pending_activation' && isPaid && !hasValidVehicle) {
                statusLabel = 'Paid · Attach Vehicle';
              }

              const vehicleDisplay = linkedVehicle
                ? `${linkedVehicle.brand} ${linkedVehicle.model} (${linkedVehicle.registrationNumber})`
                : tag.vehicleId
                  ? vehiclesLoaded
                    ? 'Deleted Vehicle (Unlinked)'
                    : 'Loading vehicle...'
                  : 'Unassigned';

              return (
                <div
                  key={tag.tagId}
                  className={`flex flex-col justify-between gap-4 rounded-2xl border bg-white p-5 ${
                    isRevoked
                      ? 'border-red-200 bg-red-50/20'
                      : isDigital && !isPaid
                        ? 'border-amber-300 bg-amber-50/20'
                        : 'border-[#E2E8F0]'
                  }`}
                >
                  <div className="space-y-2">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <p className="font-mono-tabular text-xs font-bold text-[#168B8B]">
                          {tag.tagId}
                        </p>
                        <p className="mt-1 font-display text-base font-bold capitalize text-[#0B1D33]">
                          {tag.tagType.replace(/_/g, ' ')} Tag
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {isDigital &&
                          (isPaid ? (
                            <span className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[11px] font-bold text-emerald-800">
                              <CheckCircle2 className="h-3 w-3" />
                              Payment Confirmed
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={payingTagId === tag.tagId || busyTag === tag.tagId}
                              onClick={() => void handlePayAndActivate(tag)}
                              title={
                                isRevoked
                                  ? 'Click to cancel revoke, pay ₹149, and activate this tag'
                                  : 'Click to pay ₹149 and activate this tag'
                              }
                              className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-amber-400 bg-amber-100 px-2.5 py-1 text-[11px] font-bold text-amber-950 transition-colors hover:bg-amber-200 disabled:cursor-not-allowed disabled:opacity-60"
                            >
                              <CreditCard className="h-3 w-3" />
                              {payingTagId === tag.tagId
                                ? 'Processing...'
                                : isRevoked
                                  ? 'Payment Pending · Pay & Restore'
                                  : 'Payment Pending · Click to Pay'}
                            </button>
                          ))}
                        <span
                          className={`inline-flex items-center rounded-lg px-2.5 py-1 text-[11px] font-bold capitalize ${
                            tag.status === 'active'
                              ? 'bg-[#0B1D33] text-white'
                              : isRevoked
                                ? 'bg-red-100 text-red-800'
                                : 'bg-slate-100 text-[#0B1D33]'
                          }`}
                        >
                          {statusLabel}
                        </span>
                      </div>
                    </div>

                    <div className="text-xs text-[#64748B] space-y-1 pt-1">
                      <p className="flex items-center gap-1.5">
                        <Car className="h-3.5 w-3.5 text-[#168B8B]" />
                        <span>
                          Vehicle:{' '}
                          <strong
                            className={
                              tag.vehicleId && vehiclesLoaded && !linkedVehicle
                                ? 'text-amber-800'
                                : 'text-[#0B1D33]'
                            }
                          >
                            {vehicleDisplay}
                          </strong>
                        </span>
                      </p>
                      <p className="flex items-center gap-1.5">
                        <Clock className="h-3.5 w-3.5 text-[#64748B]" />
                        <span>
                          Generated:{' '}
                          <strong className="text-[#0B1D33]">
                            {formatTimestampDisplay(tag.createdAt)}
                          </strong>
                        </span>
                      </p>
                      {Boolean(tag.activatedAt) && (!isDigital || isPaid) && (
                        <p className="flex items-center gap-1.5">
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-700" />
                          <span>
                            Activated:{' '}
                            <strong className="text-[#0B1D33]">
                              {formatTimestampDisplay(tag.activatedAt)}
                            </strong>
                          </span>
                        </p>
                      )}
                    </div>
                  </div>

                  <div className="border-t border-[#E2E8F0] pt-4 space-y-3">
                    <div className="flex flex-wrap items-center gap-2">
                      {(isDigital && (!tag.vehicleId || (vehiclesLoaded && !linkedVehicle)) && !isRevoked) ||
                        (!isDigital && tag.status === 'pending_activation' && Boolean(tag.activatedAt) &&
                          (!tag.vehicleId || (vehiclesLoaded && !linkedVehicle))) ? (
                        <button
                          type="button"
                          onClick={() => openAttachModal(tag)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[#FFC900] px-3 py-2 text-xs font-bold text-[#0B1D33] hover:bg-[#eab800]"
                        >
                          <Car className="h-3.5 w-3.5" />
                          Attach Vehicle
                        </button>
                      ) : null}

                      {isDigital && !isPaid && !isRevoked && (
                        <button
                          type="button"
                          disabled={payingTagId === tag.tagId}
                          onClick={() => void handlePayAndActivate(tag)}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B1D33] px-3 py-2 text-xs font-bold text-white hover:bg-[#07182B] disabled:opacity-60"
                        >
                          <CreditCard className="h-3.5 w-3.5 text-[#FFC900]" />
                          {payingTagId === tag.tagId
                            ? 'Processing...'
                            : 'Pay ₹149 & Activate'}
                        </button>
                      )}

                      {tag.publicToken && !isRevoked && (
                        <>
                          <button
                            type="button"
                            onClick={() => setSelectedTag(tag)}
                            className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] bg-[#F5F7FA] px-3 py-2 text-xs font-bold text-[#0B1D33] hover:bg-slate-200/70"
                          >
                            <QrCode className="h-3.5 w-3.5" />
                            Sticker & Details
                          </button>
                          <Link
                            to={`/scan/${tag.publicToken}`}
                            className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-xs font-semibold text-[#0B1D33] hover:bg-[#F5F7FA]"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                            Test Scan Page
                          </Link>
                          <button
                            type="button"
                            onClick={() => copyScanUrl(tag)}
                            className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-xs font-semibold text-[#0B1D33] hover:bg-[#F5F7FA]"
                          >
                            {copiedId === tag.tagId ? (
                              <>
                                <Check className="h-3.5 w-3.5 text-emerald-700" />
                                Copied
                              </>
                            ) : (
                              <>
                                <Copy className="h-3.5 w-3.5" />
                                Copy URL
                              </>
                            )}
                          </button>
                        </>
                      )}

                      {tag.status === 'active' && (
                        <button
                          type="button"
                          disabled={busyTag === tag.tagId}
                          onClick={() => void updateStatus(tag, 'temporarily_disabled')}
                          className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] px-3 py-2 text-xs font-semibold text-[#0B1D33]"
                        >
                          <Pause className="h-3.5 w-3.5" />
                          Pause
                        </button>
                      )}

                      {canResume && (
                        <button
                          type="button"
                          disabled={busyTag === tag.tagId}
                          onClick={() => void updateStatus(tag, 'active')}
                          className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800"
                        >
                          <Play className="h-3.5 w-3.5" />
                          Resume
                        </button>
                      )}

                      {!isRevoked && !confirmingRevoke && (
                        <button
                          type="button"
                          disabled={busyTag === tag.tagId}
                          onClick={() => setConfirmRevokeTagId(tag.tagId)}
                          className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-3 py-2 text-xs font-semibold text-red-700 hover:bg-red-50"
                        >
                          <Ban className="h-3.5 w-3.5" />
                          Revoke
                        </button>
                      )}

                      {isRevoked && (
                        <button
                          type="button"
                          disabled={busyTag === tag.tagId || payingTagId === tag.tagId}
                          onClick={() => void handleCancelRevoke(tag)}
                          className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-bold text-emerald-900 hover:bg-emerald-100 disabled:opacity-60"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          {busyTag === tag.tagId ? 'Restoring...' : 'Cancel Revoke'}
                        </button>
                      )}

                      {isRevoked && !confirmingDelete && (
                        <button
                          type="button"
                          disabled={busyTag === tag.tagId}
                          onClick={() => setConfirmDeleteTagId(tag.tagId)}
                          className="inline-flex items-center gap-1 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-bold text-red-700 hover:bg-red-100"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          Delete Revoked Tag
                        </button>
                      )}
                    </div>

                    {isDigital && !isPaid && !isRevoked && (
                      <p className="text-[11px] font-medium text-amber-900">
                        Scanning and visitor alerts are blocked until payment is confirmed. Click{' '}
                        <button
                          type="button"
                          disabled={payingTagId === tag.tagId}
                          onClick={() => void handlePayAndActivate(tag)}
                          className="font-bold underline hover:text-amber-700"
                        >
                          Payment Pending
                        </button>{' '}
                        to pay & activate.
                      </p>
                    )}

                    {!isRevoked && confirmingRevoke && (
                      <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950 space-y-2">
                        <p className="font-semibold">
                          Revoke tag {tag.tagId}? Scanning will stop immediately (you can cancel revoke later if needed).
                        </p>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={busyTag === tag.tagId}
                            onClick={() => void updateStatus(tag, 'revoked')}
                            className="rounded-lg bg-red-700 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-red-800 disabled:opacity-60"
                          >
                            {busyTag === tag.tagId ? 'Revoking...' : 'Confirm Revoke'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmRevokeTagId(null)}
                            className="rounded-lg border border-amber-200 bg-white px-3 py-1.5 text-[11px] font-semibold text-[#0B1D33]"
                          >
                            Keep Tag
                          </button>
                        </div>
                      </div>
                    )}

                    {isRevoked && confirmingDelete && (
                      <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-900 space-y-2">
                        <p className="font-semibold">
                          Permanently delete revoked tag {tag.tagId}? This cannot be undone.
                        </p>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            disabled={busyTag === tag.tagId}
                            onClick={() => void deleteSingleRevokedTag(tag)}
                            className="rounded-lg bg-red-700 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-red-800 disabled:opacity-60"
                          >
                            {busyTag === tag.tagId ? 'Deleting...' : 'Confirm Delete'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteTagId(null)}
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

      {/* Attach Vehicle to Digital QR Modal */}
      {attachTargetTag && (
        <div
          onClick={() => setAttachTargetTag(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-3 sm:p-5"
          role="dialog"
          aria-modal="true"
          aria-label={`Attach Vehicle to ${attachTargetTag.tagId}`}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative flex w-full max-w-lg max-h-[calc(100vh-2rem)] flex-col overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white shadow-xl"
          >
            <div className="flex shrink-0 items-start justify-between gap-3 border-b border-[#E2E8F0] bg-white px-6 py-4">
              <div>
                <p className="font-mono-tabular text-xs font-bold text-[#168B8B]">
                  {attachTargetTag.tagId}
                </p>
                <h2 className="font-display text-lg font-bold text-[#0B1D33]">
                  Attach a Vehicle to Your QR Tag
                </h2>
                <p className="text-xs text-[#64748B]">
                  {attachTargetTag.tagType !== 'digital'
                    ? 'Sticker PIN already verified — attaching a replacement vehicle will reactivate this tag.'
                    : entitlement.isTagPaid(attachTargetTag)
                      ? 'Payment confirmed — attaching a vehicle will activate this QR immediately.'
                      : 'Payment is still pending — you can link a vehicle now, and scanning will activate once ₹149 payment is completed.'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setAttachTargetTag(null)}
                aria-label="Close Attach Modal"
                className="rounded-lg border border-[#E2E8F0] p-1.5 text-[#64748B] hover:bg-slate-100 hover:text-[#0B1D33]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="overflow-y-auto p-6 space-y-5">

            <div className="flex gap-1 rounded-xl bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setAttachMode('existing')}
                className={`flex-1 rounded-lg py-2 text-xs font-bold transition-colors ${
                  attachMode === 'existing'
                    ? 'bg-white text-[#0B1D33] shadow-sm'
                    : 'text-[#64748B] hover:text-[#0B1D33]'
                }`}
              >
                Select Existing Vehicle ({eligibleVehiclesForAttach.length})
              </button>
              <button
                type="button"
                onClick={() => setAttachMode('new')}
                className={`flex-1 rounded-lg py-2 text-xs font-bold transition-colors ${
                  attachMode === 'new'
                    ? 'bg-white text-[#0B1D33] shadow-sm'
                    : 'text-[#64748B] hover:text-[#0B1D33]'
                }`}
              >
                <span className="inline-flex items-center gap-1">
                  <Plus className="h-3.5 w-3.5" />
                  Create New Vehicle
                </span>
              </button>
            </div>

            {attachMode === 'existing' ? (
              <form onSubmit={handleConfirmAttachExisting} className="space-y-4">
                {eligibleVehiclesForAttach.length === 0 ? (
                  <div className="rounded-xl border border-[#E2E8F0] bg-[#F5F7FA] p-4 text-xs text-[#64748B] space-y-2">
                    <p className="font-semibold text-[#0B1D33]">
                      No unassigned vehicles available.
                    </p>
                    <p>
                      {vehicles.length > 0
                        ? 'All of your registered vehicles already have a Digital QR tag assigned (max 1 Digital QR per vehicle).'
                        : 'You have not registered any vehicles yet.'}
                    </p>
                    <button
                      type="button"
                      onClick={() => setAttachMode('new')}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#FFC900] px-3 py-1.5 text-xs font-bold text-[#0B1D33]"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Create New Vehicle Here
                    </button>
                  </div>
                ) : (
                  <>
                    <div>
                      <label className="block text-xs font-semibold text-[#0B1D33]">
                        Choose Vehicle (only vehicles without a Digital QR are shown)
                      </label>
                      <select
                        required
                        value={selectedVehicleId}
                        onChange={(e) => setSelectedVehicleId(e.target.value)}
                        className="mt-1.5 w-full rounded-xl border border-[#E2E8F0] px-3 py-2.5 text-sm"
                      >
                        {eligibleVehiclesForAttach.map((v) => (
                          <option key={v.vehicleId} value={v.vehicleId}>
                            {v.brand} {v.model} · {v.registrationNumber} ({v.vehicleType})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="flex justify-end gap-2 pt-2">
                      <button
                        type="button"
                        onClick={() => setAttachTargetTag(null)}
                        className="rounded-xl border border-[#E2E8F0] px-4 py-2 text-xs font-semibold text-[#0B1D33]"
                      >
                        Skip for Now
                      </button>
                      <button
                        type="submit"
                        disabled={attaching || !selectedVehicleId}
                        className="rounded-xl bg-[#0B1D33] px-5 py-2 text-xs font-bold text-white hover:bg-[#07182B] disabled:opacity-60"
                      >
                        {attaching ? 'Attaching...' : 'Attach Vehicle'}
                      </button>
                    </div>
                  </>
                )}
              </form>
            ) : (
              <form onSubmit={handleCreateAndAttachVehicle} className="space-y-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-semibold">Vehicle Type</label>
                    <select
                      value={newVehicleForm.vehicleType}
                      onChange={(e) =>
                        setNewVehicleForm({
                          ...newVehicleForm,
                          vehicleType: e.target.value as VehicleType,
                        })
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
                    <label className="block text-xs font-semibold">Registration Number</label>
                    <input
                      type="text"
                      required
                      placeholder="MH 12 AB 1234"
                      value={newVehicleForm.registrationNumber}
                      onChange={(e) =>
                        setNewVehicleForm({
                          ...newVehicleForm,
                          registrationNumber: e.target.value,
                        })
                      }
                      className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 font-mono-tabular text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold">Brand</label>
                    <input
                      type="text"
                      required
                      placeholder="Tata / Hyundai / Honda"
                      value={newVehicleForm.brand}
                      onChange={(e) =>
                        setNewVehicleForm({ ...newVehicleForm, brand: e.target.value })
                      }
                      className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold">Model</label>
                    <input
                      type="text"
                      required
                      placeholder="Nexon / i20 / Activa"
                      value={newVehicleForm.model}
                      onChange={(e) =>
                        setNewVehicleForm({ ...newVehicleForm, model: e.target.value })
                      }
                      className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold">Colour</label>
                    <input
                      type="text"
                      placeholder="Silver / White"
                      value={newVehicleForm.colour}
                      onChange={(e) =>
                        setNewVehicleForm({ ...newVehicleForm, colour: e.target.value })
                      }
                      className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold">Parking Slot (Optional)</label>
                    <input
                      type="text"
                      placeholder="B1-14"
                      value={newVehicleForm.parkingSlot}
                      onChange={(e) =>
                        setNewVehicleForm({
                          ...newVehicleForm,
                          parkingSlot: e.target.value,
                        })
                      }
                      className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold">Parking Location (Optional)</label>
                  <input
                    type="text"
                    placeholder="Palm Meadows Residency"
                    value={newVehicleForm.parkingLocation}
                    onChange={(e) =>
                      setNewVehicleForm({
                        ...newVehicleForm,
                        parkingLocation: e.target.value,
                      })
                    }
                    className="mt-1 w-full rounded-xl border border-[#E2E8F0] px-3 py-2 text-sm"
                  />
                </div>
                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setAttachTargetTag(null)}
                    className="rounded-xl border border-[#E2E8F0] px-4 py-2 text-xs font-semibold text-[#0B1D33]"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={attaching}
                    className="rounded-xl bg-[#FFC900] px-5 py-2 text-xs font-bold text-[#0B1D33] hover:bg-[#eab800] disabled:opacity-60"
                  >
                    {attaching ? 'Creating & Attaching...' : 'Create Vehicle & Attach'}
                  </button>
                </div>
              </form>
            )}
            </div>
          </div>
        </div>
      )}

      {/* Centered Landscape Printable Sticker & Tag Details Modal */}
      {activeSelectedTag && activeSelectedTag.publicToken && (() => {
        const modalVehicle = activeSelectedTag.vehicleId
          ? vehiclesById.get(activeSelectedTag.vehicleId)
          : undefined;
        const modalIsDigital = activeSelectedTag.tagType === 'digital';
        const modalIsPaid = !modalIsDigital || entitlement.isTagPaid(activeSelectedTag);
        const modalNeedsVehicle =
          (modalIsDigital && (!activeSelectedTag.vehicleId || (vehiclesLoaded && !modalVehicle))) ||
          (!modalIsDigital && activeSelectedTag.status === 'pending_activation' &&
            Boolean(activeSelectedTag.activatedAt) &&
            (!activeSelectedTag.vehicleId || (vehiclesLoaded && !modalVehicle)));

        return (
          <div
            onClick={() => setSelectedTag(null)}
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-3 sm:p-5"
            role="dialog"
            aria-modal="true"
            aria-label={`Printable Sticker ${activeSelectedTag.tagId}`}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="relative flex w-full max-w-3xl max-h-[calc(100vh-2rem)] flex-col overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white shadow-2xl"
            >
              <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[#E2E8F0] bg-white px-5 py-3.5">
                <div className="min-w-0">
                  <h2 className="truncate font-display text-base sm:text-lg font-bold text-[#0B1D33]">
                    Tag Details · {activeSelectedTag.tagId}
                  </h2>
                  <p className="text-xs text-[#64748B]">
                    Generated {formatTimestampDisplay(activeSelectedTag.createdAt)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedTag(null)}
                  aria-label="Close Preview"
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-[#E2E8F0] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#64748B] hover:bg-slate-100 hover:text-[#0B1D33]"
                >
                  <X className="h-4 w-4" />
                  <span className="hidden sm:inline">Close</span>
                </button>
              </div>

              <div className="overflow-y-auto p-5">
                <div className="grid grid-cols-1 items-center gap-5 md:grid-cols-[auto_1fr]">
                  <div className="flex flex-col items-center justify-center rounded-xl border border-[#E2E8F0] bg-[#F5F7FA]/70 p-4">
                    <QrSticker
                      scanUrl={`${window.location.origin}/scan/${activeSelectedTag.publicToken}`}
                      tagId={activeSelectedTag.tagId}
                      size="sm"
                      showActions
                    />
                  </div>

                  <div className="flex flex-col justify-between gap-4 min-w-0">
                    <div className="rounded-xl border border-[#E2E8F0] bg-white p-3.5 text-xs space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold uppercase tracking-wide text-[#64748B]">
                          {activeSelectedTag.tagType.replace(/_/g, ' ')} Tag
                        </span>
                        <span
                          className={`inline-flex items-center rounded-lg px-2.5 py-0.5 text-[11px] font-bold capitalize ${
                            activeSelectedTag.status === 'active'
                              ? 'bg-[#0B1D33] text-white'
                              : activeSelectedTag.status === 'revoked'
                                ? 'bg-red-100 text-red-800'
                                : 'bg-slate-100 text-[#0B1D33]'
                          }`}
                        >
                          {activeSelectedTag.status.replace(/_/g, ' ')}
                        </span>
                      </div>
                      <p className="flex items-center gap-1.5 text-[#64748B]">
                        <Car className="h-3.5 w-3.5 shrink-0 text-[#168B8B]" />
                        <span>
                          Vehicle:{' '}
                          <strong className="text-[#0B1D33]">
                            {modalVehicle
                              ? `${modalVehicle.brand} ${modalVehicle.model} (${modalVehicle.registrationNumber})`
                              : activeSelectedTag.vehicleId
                                ? vehiclesLoaded
                                  ? 'Deleted Vehicle (Unlinked)'
                                  : 'Loading...'
                                : 'Unassigned'}
                          </strong>
                        </span>
                      </p>
                      {Boolean(activeSelectedTag.activatedAt) && modalIsPaid && (
                        <p className="flex items-center gap-1.5 text-[#64748B]">
                          <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-700" />
                          <span>
                            Activated:{' '}
                            <strong className="text-[#0B1D33]">
                              {formatTimestampDisplay(activeSelectedTag.activatedAt)}
                            </strong>
                          </span>
                        </p>
                      )}
                    </div>

                    {activeSelectedTag.status !== 'active' && (
                      <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-950 space-y-2.5">
                        <div>
                          <strong>Inactive QR:</strong>{' '}
                          {modalIsDigital && !modalIsPaid
                            ? 'Payment is pending. Complete ₹149 payment to activate this tag for visitor scanning.'
                            : modalNeedsVehicle && !modalIsDigital
                              ? 'Your sticker PIN was previously verified. Attach a replacement vehicle to reactivate this tag.'
                              : modalNeedsVehicle
                                ? 'Attach a vehicle to activate this QR.'
                              : !modalIsDigital && activeSelectedTag.status === 'pending_activation'
                                ? 'Use Activate Physical PIN to enter the sticker PIN and assign your vehicle.'
                                : activeSelectedTag.status === 'revoked'
                                  ? 'This sticker is currently revoked.'
                                  : 'This sticker is currently paused and will not accept alerts until resumed.'}
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {modalIsDigital && !modalIsPaid && (
                            <button
                              type="button"
                              disabled={
                                payingTagId === activeSelectedTag.tagId ||
                                busyTag === activeSelectedTag.tagId
                              }
                              onClick={() => void handlePayAndActivate(activeSelectedTag)}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B1D33] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#07182B] disabled:opacity-60"
                            >
                              <CreditCard className="h-3.5 w-3.5 text-[#FFC900]" />
                              {payingTagId === activeSelectedTag.tagId
                                ? 'Processing...'
                                : 'Payment Pending · Pay ₹149 & Activate'}
                            </button>
                          )}
                          {modalNeedsVehicle && activeSelectedTag.status !== 'revoked' && (
                            <button
                              type="button"
                              onClick={() => {
                                const target = activeSelectedTag;
                                setSelectedTag(null);
                                openAttachModal(target);
                              }}
                              className="inline-flex items-center gap-1.5 rounded-lg bg-[#FFC900] px-3 py-1.5 text-xs font-bold text-[#0B1D33] hover:bg-[#eab800]"
                            >
                              <Car className="h-3.5 w-3.5" />
                              Attach Vehicle
                            </button>
                          )}
                        </div>
                      </div>
                    )}

                    <div className="rounded-xl border border-[#E2E8F0] bg-[#F5F7FA] p-3.5">
                      <p className="text-[11px] font-semibold uppercase tracking-wide text-[#64748B]">
                        Live Scan Link
                      </p>
                      <p className="mt-1 break-all font-mono-tabular text-[11px] text-[#0B1D33]">
                        {`${window.location.origin}/scan/${activeSelectedTag.publicToken}`}
                      </p>
                      <div className="mt-3 flex flex-wrap gap-2">
                        <Link
                          to={`/scan/${activeSelectedTag.publicToken}`}
                          className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#FFC900] px-3 py-2 text-xs font-bold text-[#0B1D33] hover:bg-[#eab800]"
                        >
                          <ExternalLink className="h-3.5 w-3.5" />
                          Open Scan Page
                        </Link>
                        <button
                          type="button"
                          onClick={() => copyScanUrl(activeSelectedTag)}
                          className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-xs font-semibold text-[#0B1D33] hover:bg-slate-50"
                        >
                          {copiedId === activeSelectedTag.tagId ? (
                            <>
                              <Check className="h-3.5 w-3.5 text-emerald-700" />
                              Copied
                            </>
                          ) : (
                            <>
                              <Copy className="h-3.5 w-3.5" />
                              Copy Link
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        );
      })()}
      {payModalTag && (
        <DigitalQrPayModal
          tagId={payModalTag.tagId}
          userEmail={firebaseUser?.email}
          userName={profile?.fullName || firebaseUser?.displayName}
          getIdToken={getIdToken}
          onPaid={(res) => {
            const paidTag = payModalTag;
            setPayModalTag(null);
            setPayingTagId('');
            const hasValidVehicle = Boolean(
              paidTag.vehicleId &&
                (!vehiclesLoaded || vehiclesById.has(paidTag.vehicleId))
            );
            if (hasValidVehicle) {
              setNotice(
                `Payment confirmed (Invoice ${res.invoiceNumber})! Digital QR ${paidTag.tagId} is now Active and scannable.`
              );
            } else {
              setNotice(
                `Payment confirmed (Invoice ${res.invoiceNumber})! Attach a vehicle to Digital QR ${paidTag.tagId} to start receiving scans.`
              );
              openAttachModal({
                ...paidTag,
                vehicleId: undefined,
                paymentStatus: 'paid',
                status: 'pending_activation',
              });
            }
          }}
          onClose={() => {
            setPayModalTag(null);
            setPayingTagId('');
          }}
        />
      )}
    </DashboardLayout>
  );
}
