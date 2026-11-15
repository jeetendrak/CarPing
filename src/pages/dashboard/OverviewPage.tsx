import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { collection, query, where, onSnapshot } from 'firebase/firestore';
import { Car, QrCode, Bell, CheckCircle2, FileWarning, Plus } from 'lucide-react';
import { DashboardLayout } from '../../layouts/DashboardLayout.tsx';
import { useAuth } from '../../contexts/AuthContext.tsx';
import { db, handleFirestoreError, OperationType } from '../../services/firebase.ts';
import type { AlertRecord, QrTag, Vehicle, VehicleDocument } from '../../types/index.ts';

export function OverviewPage() {
  const { firebaseUser } = useAuth();
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [tags, setTags] = useState<QrTag[]>([]);
  const [alerts, setAlerts] = useState<AlertRecord[]>([]);
  const [docs, setDocs] = useState<VehicleDocument[]>([]);

  useEffect(() => {
    if (!firebaseUser) return;
    const uid = firebaseUser.uid;

    const u1 = onSnapshot(
      query(collection(db, 'vehicles'), where('ownerId', '==', uid)),
      (snap) => setVehicles(snap.docs.map((d) => d.data() as Vehicle)),
      (err) => handleFirestoreError(err, OperationType.LIST, 'vehicles')
    );
    const u2 = onSnapshot(
      query(collection(db, 'qrTags'), where('ownerId', '==', uid)),
      (snap) => setTags(snap.docs.map((d) => d.data() as QrTag)),
      (err) => handleFirestoreError(err, OperationType.LIST, 'qrTags')
    );
    const u3 = onSnapshot(
      query(collection(db, 'alerts'), where('ownerId', '==', uid)),
      (snap) => setAlerts(snap.docs.map((d) => d.data() as AlertRecord)),
      (err) => handleFirestoreError(err, OperationType.LIST, 'alerts')
    );
    const u4 = onSnapshot(
      query(collection(db, 'vehicleDocuments'), where('ownerId', '==', uid)),
      (snap) => setDocs(snap.docs.map((d) => d.data() as VehicleDocument)),
      (err) => handleFirestoreError(err, OperationType.LIST, 'vehicleDocuments')
    );

    return () => {
      u1();
      u2();
      u3();
      u4();
    };
  }, [firebaseUser]);

  const activeTags = tags.filter((t) => t.status === 'active').length;
  const pendingTags = tags.filter((t) => t.status === 'pending_activation').length;
  const openAlerts = alerts.filter((a) => !['resolved', 'closed'].includes(a.status)).length;
  const resolvedAlerts = alerts.filter((a) => ['resolved', 'closed'].includes(a.status)).length;
  const upcomingExpiries = docs.filter((d) => {
    const diffDays = Math.ceil(
      (new Date(d.expiryDate).getTime() - Date.now()) / (1000 * 60 * 60 * 24)
    );
    return diffDays <= 30;
  }).length;

  const stats = [
    { label: 'Total Vehicles', value: vehicles.length, icon: Car, to: '/dashboard/vehicles' },
    { label: 'Active QR Tags', value: activeTags, icon: QrCode, to: '/dashboard/tags' },
    { label: 'Open Alerts', value: openAlerts, icon: Bell, to: '/dashboard/alerts' },
    { label: 'Resolved Issues', value: resolvedAlerts, icon: CheckCircle2, to: '/dashboard/alerts' },
    { label: 'Pending Activations', value: pendingTags, icon: QrCode, to: '/activate-tag' },
    { label: 'Expiring Docs (≤30d)', value: upcomingExpiries, icon: FileWarning, to: '/dashboard/documents' },
  ];

  return (
    <DashboardLayout title="Owner Overview" breadcrumb="Dashboard / Overview">
      <div className="space-y-8">
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
          {stats.map((s) => {
            const Icon = s.icon;
            return (
              <Link
                key={s.label}
                to={s.to}
                className="rounded-2xl border border-[#E2E8F0] bg-white p-4 transition-colors hover:border-[#0B1D33]"
              >
                <div className="flex items-center justify-between">
                  <span className="text-xs font-medium text-[#64748B]">{s.label}</span>
                  <Icon className="h-4 w-4 text-[#168B8B]" />
                </div>
                <p className="mt-3 font-mono-tabular text-2xl font-extrabold text-[#0B1D33]">
                  {s.value}
                </p>
              </Link>
            );
          })}
        </div>

        {/* Quick Actions */}
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-[#E2E8F0] bg-white p-5">
          <div>
            <h2 className="font-display text-base font-bold text-[#0B1D33]">
              Quick Vehicle & QR Actions
            </h2>
            <p className="text-xs text-[#64748B]">
              Add your car or bike, generate an instant digital QR, or activate a physical sticker PIN.
            </p>
          </div>
          <div className="flex flex-wrap gap-2.5">
            <Link
              to="/dashboard/vehicles"
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#FFC900] px-4 py-2 text-xs font-bold text-[#0B1D33] hover:bg-[#eab800]"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Vehicle
            </Link>
            <Link
              to="/activate-tag"
              className="rounded-xl border border-[#E2E8F0] bg-white px-4 py-2 text-xs font-semibold text-[#0B1D33] hover:bg-[#F5F7FA]"
            >
              Activate Sticker PIN
            </Link>
            <Link
              to="/dashboard/messages"
              className="rounded-xl bg-[#0B1D33] px-4 py-2 text-xs font-semibold text-white hover:bg-[#07182B]"
            >
              Open Inbox
            </Link>
          </div>
        </div>

        {/* Recent Alerts Table */}
        <div className="overflow-hidden rounded-2xl border border-[#E2E8F0] bg-white">
          <div className="flex items-center justify-between border-b border-[#E2E8F0] px-6 py-4">
            <h2 className="font-display text-base font-bold text-[#0B1D33]">
              Recent Parking & Emergency Alerts
            </h2>
            <Link to="/dashboard/alerts" className="text-xs font-semibold text-[#168B8B] hover:underline">
              View All
            </Link>
          </div>

          {alerts.length === 0 ? (
            <div className="p-8 text-center">
              <p className="text-sm font-medium text-[#0B1D33]">No alerts yet</p>
              <p className="mt-1 text-xs text-[#64748B]">
                When someone scans your active CarPing QR sticker, their alert appears here in real time.
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-[#E2E8F0] bg-[#F5F7FA] text-xs font-semibold text-[#64748B]">
                  <tr>
                    <th className="px-6 py-3">Reference</th>
                    <th className="px-6 py-3">Vehicle</th>
                    <th className="px-6 py-3">Issue</th>
                    <th className="px-6 py-3">Urgency</th>
                    <th className="px-6 py-3">Status</th>
                    <th className="px-6 py-3 text-right">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0]">
                  {alerts.slice(0, 8).map((a) => (
                    <tr key={a.alertId} className="hover:bg-[#F5F7FA]/60">
                      <td className="px-6 py-3.5 font-mono-tabular text-xs font-semibold">
                        {a.visitorReference || a.alertId.slice(-6).toUpperCase()}
                      </td>
                      <td className="px-6 py-3.5 text-xs text-[#0B1D33]">
                        {a.vehicleLabel || a.vehicleId}
                      </td>
                      <td className="px-6 py-3.5 text-xs font-medium text-[#0B1D33]">
                        {a.issueCategory}
                      </td>
                      <td className="px-6 py-3.5 text-xs capitalize">
                        <span
                          className={
                            a.urgency === 'emergency'
                              ? 'font-bold text-red-600'
                              : a.urgency === 'high'
                                ? 'font-semibold text-amber-700'
                                : 'text-[#64748B]'
                          }
                        >
                          {a.urgency}
                        </span>
                      </td>
                      <td className="px-6 py-3.5 text-xs capitalize text-[#0B1D33]">
                        {a.status.replace(/_/g, ' ')}
                      </td>
                      <td className="px-6 py-3.5 text-right">
                        <Link
                          to={
                            a.conversationId
                              ? `/dashboard/messages?conversationId=${encodeURIComponent(a.conversationId)}`
                              : '/dashboard/messages'
                          }
                          className="text-xs font-semibold text-[#168B8B] hover:underline"
                        >
                          Respond
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </DashboardLayout>
  );
}
