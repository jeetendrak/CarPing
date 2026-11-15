import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { collection, query, where, onSnapshot } from 'firebase/firestore';
import {
  QrCode,
  ExternalLink,
  Pause,
  Play,
  Ban,
  Copy,
  Check,
  Sparkles,
  X,
} from 'lucide-react';
import { DashboardLayout } from '../../layouts/DashboardLayout.tsx';
import { useAuth } from '../../contexts/AuthContext.tsx';
import { db, handleFirestoreError, OperationType } from '../../services/firebase.ts';
import {
  createLiveTestKitDirect,
  isJsonResponse,
  updateTagStatusDirect,
} from '../../services/tagFallback.ts';
import type { QrTag, TagStatus } from '../../types/index.ts';
import { QrSticker } from '../../components/QrSticker.tsx';

export function TagsPage() {
  const { firebaseUser, getIdToken } = useAuth();
  const [tags, setTags] = useState<QrTag[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [selectedTag, setSelectedTag] = useState<QrTag | null>(null);
  const [busyTag, setBusyTag] = useState('');
  const [creatingTest, setCreatingTest] = useState(false);
  const [copiedId, setCopiedId] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const autoSeededRef = useRef(false);

  useEffect(() => {
    if (!firebaseUser) return;
    const unsub = onSnapshot(
      query(collection(db, 'qrTags'), where('ownerId', '==', firebaseUser.uid)),
      (snap) => {
        setTags(snap.docs.map((d) => d.data() as QrTag));
        setLoaded(true);
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'qrTags')
    );
    return () => unsub();
  }, [firebaseUser]);

  // Automatically provision 1 live scannable digital QR tag for JeetendraKulkarni1@gmail.com if none exists yet
  useEffect(() => {
    if (!loaded || !firebaseUser || autoSeededRef.current) return;
    const isOwnerAccount =
      firebaseUser.email?.toLowerCase() === 'jeetendrakulkarni1@gmail.com';
    const hasActiveDigital = tags.some(
      (t) => t.tagType === 'digital' && t.status === 'active' && Boolean(t.publicToken)
    );
    if (isOwnerAccount && firebaseUser.emailVerified && !hasActiveDigital) {
      autoSeededRef.current = true;
      setCreatingTest(true);
      createLiveTestKitDirect(firebaseUser.uid)
        .then((res) => {
          setNotice(
            `Activated live test QR tag (${res.tagId}) on your account for full end-to-end testing.`
          );
        })
        .catch((err) => {
          setError(err instanceof Error ? err.message : 'Could not auto-create test QR tag');
        })
        .finally(() => setCreatingTest(false));
    }
  }, [loaded, firebaseUser, tags]);

  const handleCreateLiveTestTag = async () => {
    if (!firebaseUser) return;
    setCreatingTest(true);
    setError('');
    setNotice('');
    try {
      const created = await createLiveTestKitDirect(firebaseUser.uid);
      setNotice(`Live test QR tag ${created.tagId} is active and ready to scan.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create live QR tag');
    } finally {
      setCreatingTest(false);
    }
  };

  const updateStatus = async (tag: QrTag, status: TagStatus) => {
    if (!firebaseUser) return;
    setBusyTag(tag.tagId);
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
        body: JSON.stringify({ tagId: tag.tagId, status }),
      });
      if (isJsonResponse(res)) {
        const d = (await res.json()) as { error?: string };
        if (!res.ok) throw new Error(d.error || 'Failed to update tag');
        return;
      }

      // Static host fallback
      await updateTagStatusDirect(firebaseUser.uid, tag, status);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Status update failed');
    } finally {
      setBusyTag('');
    }
  };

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
            Download print-ready PNG/PDF stickers, open live visitor scan pages, or pause/revoke lost tags.
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={creatingTest}
              onClick={() => void handleCreateLiveTestTag()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#0B1D33] px-4 py-2 text-xs font-bold text-white hover:bg-[#07182B] disabled:opacity-60"
            >
              <Sparkles className="h-3.5 w-3.5 text-[#FFC900]" />
              {creatingTest ? 'Activating Live Tag...' : 'Add Live Test QR Tag'}
            </button>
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

        {tags.length === 0 ? (
          <div className="rounded-2xl border border-[#E2E8F0] bg-white p-10 text-center">
            <QrCode className="mx-auto h-8 w-8 text-[#64748B]" />
            <p className="mt-3 font-display text-base font-bold text-[#0B1D33]">
              No QR tags found
            </p>
            <p className="mt-1 text-xs text-[#64748B]">
              Click &ldquo;Add Live Test QR Tag&rdquo; above or go to My Vehicles to generate an instant digital QR tag.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {tags.map((tag) => (
              <div
                key={tag.tagId}
                className="flex flex-col justify-between gap-4 rounded-2xl border border-[#E2E8F0] bg-white p-5"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <p className="font-mono-tabular text-xs font-bold text-[#168B8B]">
                      {tag.tagId}
                    </p>
                    <p className="mt-1 font-display text-base font-bold capitalize text-[#0B1D33]">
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
                        className="inline-flex items-center gap-1 rounded-lg bg-[#0B1D33] px-3 py-2 text-xs font-bold text-white hover:bg-[#07182B]"
                      >
                        <QrCode className="h-3.5 w-3.5" />
                        Sticker & PDF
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

                  {tag.status === 'temporarily_disabled' && (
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

                  {tag.status !== 'revoked' && (
                    <button
                      type="button"
                      disabled={busyTag === tag.tagId}
                      onClick={() => void updateStatus(tag, 'revoked')}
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

      {/* Centered Printable Sticker & Live Scan Modal */}
      {selectedTag && selectedTag.publicToken && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 overflow-y-auto"
          role="dialog"
          aria-modal="true"
          aria-label={`Printable Sticker ${selectedTag.tagId}`}
        >
          <div className="relative w-full max-w-md rounded-2xl border border-[#E2E8F0] bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between gap-3 border-b border-[#E2E8F0] pb-4">
              <div>
                <h2 className="font-display text-lg font-bold text-[#0B1D33]">
                  Printable Sticker · {selectedTag.tagId}
                </h2>
                <p className="text-xs text-[#64748B]">
                  Scan with your phone camera or download print-ready PNG / PDF.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedTag(null)}
                aria-label="Close Preview"
                className="rounded-lg border border-[#E2E8F0] p-1.5 text-[#64748B] hover:text-[#0B1D33]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-5 flex flex-col items-center">
              <QrSticker
                scanUrl={`${window.location.origin}/scan/${selectedTag.publicToken}`}
                tagId={selectedTag.tagId}
                showActions
              />

              <div className="mt-5 w-full rounded-xl border border-[#E2E8F0] bg-[#F5F7FA] p-3">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-[#64748B]">
                  Live Scan Link
                </p>
                <p className="mt-1 break-all font-mono-tabular text-[11px] text-[#0B1D33]">
                  {`${window.location.origin}/scan/${selectedTag.publicToken}`}
                </p>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Link
                    to={`/scan/${selectedTag.publicToken}`}
                    className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-[#FFC900] px-3 py-2 text-xs font-bold text-[#0B1D33] hover:bg-[#eab800]"
                  >
                    <ExternalLink className="h-3.5 w-3.5" />
                    Open Scan Page
                  </Link>
                  <button
                    type="button"
                    onClick={() => copyScanUrl(selectedTag)}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#E2E8F0] bg-white px-3 py-2 text-xs font-semibold text-[#0B1D33]"
                  >
                    {copiedId === selectedTag.tagId ? (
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
      )}
    </DashboardLayout>
  );
}
