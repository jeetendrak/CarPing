import React, { createContext, useContext, useEffect, useRef, useState } from 'react';
import {
  onAuthStateChanged,
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  signOut,
  updateProfile,
  type User as FirebaseUser,
} from 'firebase/auth';
import { doc, getDoc, setDoc, updateDoc, serverTimestamp } from 'firebase/firestore';
import {
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType,
} from '../services/firebase.ts';
import { apiFetch, isJsonResponse, parseJsonResponse } from '../services/apiClient.ts';
import { BOOTSTRAPPED_SUPERADMIN_EMAIL } from '../services/tagFallback.ts';
import { normalizeContactNumber } from '../services/contactNumber.ts';
import { defaultNotificationPreferences } from '../services/notificationPreferences.ts';
import {
  getAuthTokenForCurrentClaims,
  reloadAndRefreshAuthToken,
} from '../services/authToken.ts';
import type { CarPingUser, LanguageCode, PrivateProfile } from '../types/index.ts';

interface AuthContextValue {
  firebaseUser: FirebaseUser | null;
  profile: CarPingUser | null;
  privateProfile: PrivateProfile | null;
  isAdmin: boolean;
  isSuperAdmin: boolean;
  loading: boolean;
  getIdToken: () => Promise<string | null>;
  signInWithGoogle: () => Promise<void>;
  signInEmail: (email: string, password: string) => Promise<void>;
  registerEmail: (params: {
    fullName: string;
    email: string;
    phone: string;
    password: string;
    preferredLanguage: LanguageCode;
  }) => Promise<void>;
  resendVerification: () => Promise<void>;
  resetPassword: (email: string) => Promise<void>;
  refreshUserSession: () => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [firebaseUser, setFirebaseUser] = useState<FirebaseUser | null>(null);
  const [profile, setProfile] = useState<CarPingUser | null>(null);
  const [privateProfile, setPrivateProfile] = useState<PrivateProfile | null>(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [isSuperAdmin, setIsSuperAdmin] = useState(false);
  const [loading, setLoading] = useState(true);

  // Prevent the auth-state listener from creating a default profile
  // while the registration flow creates the intended owner profile.
  const isRegisteringRef = useRef(false);

  const loadUserRecords = async (fbUser: FirebaseUser, refreshedIdToken?: string) => {
    try {
      const idToken = refreshedIdToken ?? await getAuthTokenForCurrentClaims(fbUser);
      const isBootstrapped =
        fbUser.emailVerified &&
        (fbUser.email || '').toLowerCase() === BOOTSTRAPPED_SUPERADMIN_EMAIL;

      let resolvedAdmin = false;
      let resolvedSuperAdmin = false;
      let syncedViaApi = false;

      try {
        const syncRes = await apiFetch('/api/auth/sync-session', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${idToken}`,
          },
        });
        if (syncRes.ok && isJsonResponse(syncRes)) {
          const syncData = await parseJsonResponse<{
            isAdmin?: boolean;
            isSuperAdmin?: boolean;
          }>(syncRes);
          resolvedAdmin = Boolean(syncData.isAdmin);
          resolvedSuperAdmin = Boolean(syncData.isSuperAdmin);
          syncedViaApi = true;
        }
      } catch {
        // Ignore network error; fall back to Firestore check
      }

      if (!syncedViaApi) {
        try {
          const admRef = doc(db, 'admins', fbUser.uid);
          const admSnap = await getDoc(admRef);
          if (isBootstrapped) {
            if (!admSnap.exists()) {
              await setDoc(admRef, {
                userId: fbUser.uid,
                email: fbUser.email || BOOTSTRAPPED_SUPERADMIN_EMAIL,
                role: 'super_admin',
                createdAt: serverTimestamp(),
              });
            } else if (admSnap.data().role !== 'super_admin') {
              await updateDoc(admRef, {
                email: fbUser.email || BOOTSTRAPPED_SUPERADMIN_EMAIL,
                role: 'super_admin',
              });
            }
            resolvedAdmin = true;
            resolvedSuperAdmin = true;
          } else if (admSnap.exists()) {
            const r = String(admSnap.data().role || '');
            resolvedAdmin = true;
            resolvedSuperAdmin = r === 'super_admin' || r === 'superadmin';
          }
        } catch {
          resolvedAdmin = isBootstrapped;
          resolvedSuperAdmin = isBootstrapped;
        }
      }

      setIsAdmin(resolvedAdmin);
      setIsSuperAdmin(resolvedSuperAdmin);

      const userRef = doc(db, 'users', fbUser.uid);
      let userSnap;
      try {
        userSnap = await getDoc(userRef);
      } catch (err) {
        handleFirestoreError(err, OperationType.GET, `users/${fbUser.uid}`);
      }

      if (!userSnap.exists()) {
        const newUser: CarPingUser = {
          userId: fbUser.uid,
          fullName: fbUser.displayName || fbUser.email?.split('@')[0] || 'CarPing Owner',
          preferredLanguage: 'en',
          role: resolvedSuperAdmin ? 'superadmin' : resolvedAdmin ? 'admin' : 'user',
          accountStatus: 'active',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        };
        try {
          await setDoc(userRef, newUser);
        } catch (err) {
          handleFirestoreError(err, OperationType.CREATE, `users/${fbUser.uid}`);
        }
        setProfile(newUser);
      } else {
        const existingData = userSnap.data() as CarPingUser;
        if (resolvedSuperAdmin && existingData.role !== 'superadmin') {
          try {
            await updateDoc(userRef, {
              role: 'superadmin',
              updatedAt: serverTimestamp(),
            });
            existingData.role = 'superadmin';
          } catch {
            // Non-fatal if update blocked
          }
        }
        setProfile(existingData);
      }

      const privRef = doc(db, 'privateProfiles', fbUser.uid);
      let privSnap;
      try {
        privSnap = await getDoc(privRef);
      } catch (err) {
        handleFirestoreError(err, OperationType.GET, `privateProfiles/${fbUser.uid}`);
      }

      if (!privSnap.exists()) {
        const newPriv: PrivateProfile = {
          userId: fbUser.uid,
          email: fbUser.email || '',
          phone: '',
          alternatePhone: '',
          whatsappNumber: '',
          phoneVerificationStatus: 'unverified',
          whatsappVerificationStatus: 'unverified',
          preferences: defaultNotificationPreferences(),
          privacySettings: {
            allowAnonymousMessages: true,
            allowMaskedCalls: false,
            enableEmergencyNotifications: true,
          },
          updatedAt: serverTimestamp(),
        };
        try {
          await setDoc(privRef, newPriv);
        } catch (err) {
          handleFirestoreError(err, OperationType.CREATE, `privateProfiles/${fbUser.uid}`);
        }
        setPrivateProfile(newPriv);
      } else {
        setPrivateProfile(privSnap.data() as PrivateProfile);
      }
    } catch (err) {
      console.error('Error loading user session:', err);
    }
  };

  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      setFirebaseUser(fbUser);

      // The registration function owns profile creation for this event.
      // Return without marking loading complete or starting a competing load.
      if (fbUser && isRegisteringRef.current) {
        return;
      }

      if (fbUser) {
        await loadUserRecords(fbUser);
      } else {
        setProfile(null);
        setPrivateProfile(null);
        setIsAdmin(false);
        setIsSuperAdmin(false);
      }

      setLoading(false);
    });

    return () => unsub();
  }, []);

  const getIdToken = async () => {
    if (!auth.currentUser) return null;
    return auth.currentUser.getIdToken();
  };

  const signInWithGoogle = async () => {
    await signInWithPopup(auth, googleProvider);
  };

  const signInEmail = async (email: string, password: string) => {
    await signInWithEmailAndPassword(auth, email, password);
  };

  const registerEmail = async (params: {
    fullName: string;
    email: string;
    phone: string;
    password: string;
    preferredLanguage: LanguageCode;
  }) => {
    const normalizedPhone = normalizeContactNumber(params.phone);
    if (normalizedPhone === null) throw new Error('Enter a valid Indian or international phone number.');
    isRegisteringRef.current = true;
    setLoading(true);

    let createdUser: FirebaseUser | null = null;

    try {
      const cred = await createUserWithEmailAndPassword(
        auth,
        params.email,
        params.password
      );

      createdUser = cred.user;

      await updateProfile(cred.user, {
        displayName: params.fullName,
      });

      // Create the intended owner profile before session initialization.
      await setDoc(doc(db, 'users', cred.user.uid), {
        userId: cred.user.uid,
        fullName: params.fullName,
        preferredLanguage: params.preferredLanguage,
        role: 'owner',
        accountStatus: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      // Create the private profile.
      await setDoc(doc(db, 'privateProfiles', cred.user.uid), {
        userId: cred.user.uid,
        email: params.email,
        phone: normalizedPhone,
        alternatePhone: '',
        whatsappNumber: '',
        phoneVerificationStatus: 'unverified',
        whatsappVerificationStatus: 'unverified',
        preferences: defaultNotificationPreferences(),
        privacySettings: {
          allowAnonymousMessages: true,
          allowMaskedCalls: false,
          enableEmergencyNotifications: true,
        },
        updatedAt: serverTimestamp(),
      });

      // Load the completed records into AuthContext.
      await loadUserRecords(cred.user);

      // Send verification email through the configured Auth service.
      await sendEmailVerification(cred.user);
    } catch (error) {
      // If account creation succeeded but a later step failed,
      // initialize the session so the signed-in user is not left
      // with an uninitialized AuthContext.
      if (createdUser) {
        await loadUserRecords(createdUser);
      }

      throw error;
    } finally {
      isRegisteringRef.current = false;
      setLoading(false);
    }
  };

  const resendVerification = async () => {
    if (auth.currentUser) {
      await sendEmailVerification(auth.currentUser);
    }
  };

  const resetPassword = async (email: string) => {
    await sendPasswordResetEmail(auth, email);
  };

  const refreshUserSession = async () => {
    if (auth.currentUser) {
      const currentUser = auth.currentUser;
      const idToken = await reloadAndRefreshAuthToken(currentUser);
      setFirebaseUser(currentUser);
      await loadUserRecords(currentUser, idToken);
    }
  };

  const logout = async () => {
    await signOut(auth);
  };

  return (
    <AuthContext.Provider
      value={{
        firebaseUser,
        profile,
        privateProfile,
        isAdmin,
        isSuperAdmin,
        loading,
        getIdToken,
        signInWithGoogle,
        signInEmail,
        registerEmail,
        resendVerification,
        resetPassword,
        refreshUserSession,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
