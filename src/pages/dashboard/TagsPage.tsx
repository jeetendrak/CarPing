import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { collection, query, where, onSnapshot } from 'firebase/firestore';
import { QrCode, ExternalLink, Pause, Play, Ban } from 'lucide-react';
import { DashboardLayout } from '../../layouts/DashboardLayout.tsx';
import { useAuth } from '../../contexts/AuthContext.tsx';
import { db, handleFirestoreError, OperationType } from '../../services/firebase.ts';
import type { QrTag, TagStatus } from '../../types/index.ts';
import { QrSticker } from '../../components/QrSticker.tsx';

export function TagsPage() {
  const { firebaseUser, getIdToken } = useAuth();
  const [tags, setTags] = useState<QrTag[]>([]);
  const [selectedTag, setSelectedTag] = useState<QrTag | null>(null);
  const [busyTag, setBusyTag] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!firebaseUser) return;
    const unsub = onSnapshot(
      query(collection(db, 'qrTags'), where('ownerId', '==', firebaseUser.uid)),
      (snap) => setTags(snap.docs.map((d) => d.data() as QrTag)),
      (err) => handleFirestoreError(err, OperationType.LIST, 'qrTags')
    );
    return () => unsub();
  }, [firebaseUser]);

  const updateStatus = async (tagId: string, status: TagStatus) => {
    setBusyTag(tagId);
    setError('');
    try {
      const idToken = await getIdToken();
      if (!idToken) throw new Error('Sign in required.');
      const res = await fetch('/api/tags/status', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({ tagId, status }),
      });
      const d = (await res.json()) as { error?: string };
      if (!res.ok) throw new Error(d.error || 'Failed to update tag');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Status update failed');
    } finally {
      setBusyTag('');
    }
  };

  return (
    <DashboardLayout title="QR Tags & Printable Stickers" breadcrumb="Dashboard / QR Tags">
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <p className="text-sm text-[#64748B]">
            Download print-ready PNG/PDF stickers, preview visitor scan pages, or pause/revoke lost tags.
          </p>
          <div className="flex gap-2">
            <Link
              to="/activate-tag"
              className="rounded-xl border border-[#E2E8F0] bg-white px-4 py-2 text-xs font-semibold text-[#0B1D33]"
            >
              Activate Physical PIN
            </Link>
            <Link
              to="/dashboard/vehicles"
              className="rounded-xl bg-[#FFC900] px-4 py-2 text-xs font-bold text-[#0B1D33]"
            >
              Generate Digital QR
            </Link>
          </div>
        </div>

        {error && (
          <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">
            {error}
          </div>
        )}

        {selectedTag && selectedTag.publicToken && (
          <div className="rounded-2xl border border-[#E2E8F0] bg-white p-6">
            <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-4">
              <div>
                <h2 className="font-display text-lg font-bold text-[#0B1D33]">
                  Printable Sticker · {selectedTag.tagId}
                </h2>
                <p className="text-xs text-[#64748B]">
                  High-contrast CarPing layout with quiet zone for camera scanning.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedTag(null)}
                className="rounded-lg border border-[#E2E8F0] px-3 py-1.5 text-xs font-semibold"
              >
                Close Preview
              </button>
            </div>
            <div className="mt-6 flex flex-col items-center">
              <QrSticker
                scanUrl={`${window.location.origin}/scan/${selectedTag.publicToken}`}
                tagId={selectedTag.tagId}
                showActions
              />
            </div>
          </div>
        )}

        {tags.length === 0 ? (
          <div className="rounded-2xl border border-[#E2E8F0] bg-white p-10 text-center">
            <QrCode className="mx-auto h-8 w-8 text-[#64748B]" />
            <p className="mt-3 font-display text-base font-bold text-[#0B1D33]">
              No QR tags found
            </p>
            <p className="mt-1 text-xs text-[#64748B]">
              Go to My Vehicles to generate an instant digital QR tag or activate a physical sticker.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {tags.map((tag) => (
              <div
                key={tag.tagId}
                className="rounded-2xl border border-[#E2E8F0] bg-white p-5 flex flex-col justify-between gap-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="font-mono-tabular text-xs font-bold text-[#168B8B]">
                      {tag.tagId}
                    </p>
                    <p className="mt-1 font-display text-base font-bold text-[#0B1D33] capitalize">
                      {tag.tagType.replace(/_/g, ' ')} Tag
                    </p>
                    <p className="mt-1 text-xs text-[#64748B]">
                      Status:{' '}
                      <strong className="capitalize text-[#0B1D33]">
                        {tag.status.replace(/_/g, ' ')}
                      </strong>{' '}
                      · Vehicle: {tag.vehicleId || 'Unassigned'}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 border-t border-[#E2E8F0] pt-4">
                  {tag.publicToken && (
                    <>
                      <button
                        type="button"
                        onClick={() => setSelectedTag(tag)}
                        className="inline-flex items-center gap-1 rounded-lg bg-[#0B1D33] px-3 py-2 text-xs font-bold text-white"
                      >
                        <QrCode className="h-3.5 w-3.5" />
                        Sticker & PDF
                      </button>
                      <Link
                        to={`/scan/${tag.publicToken}`}
                        target="_blank"
                        className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] px-3 py-2 text-xs font-semibold text-[#0B1D33]"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        Test Scan Page
                      </Link>
                    </>
                  )}

                  {tag.status === 'active' && (
                    <button
                      type="button"
                      disabled={busyTag === tag.tagId}
                      onClick={() => void updateStatus(tag.tagId, 'temporarily_disabled')}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] px-3 py-2 text-xs font-semibold text-[#0B1D33]"
                    >
                      <Pause className="h-3.5 w-3.5" />
                      Pause
                    </button>
                  )}

                  {tag.status === 'temporarily_disabled' && (
                    <button
                      type="button"
                      disabled={busyTag === tag.tagId}
                      onClick={() => void updateStatus(tag.tagId, 'active')}
                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800"
                    >
                      <Play className="h-3.5 w-3.5" />
                      Resume
                    </button>
                  )}

                  {tag.status !== 'revoked' && (
                    <button
                      type="button"
                      disabled={busyTag === tag.tagId}
                      onClick={() => void updateStatus(tag.tagId, 'revoked')}
                      className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-3 py-2 text-xs font-semibold text-red-700"
                    >
                      <Ban className="h-3.5 w-3.5" />
                      Revoke
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </DashboardLayout>
  );
}
