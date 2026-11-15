import React, { createContext, useContext, useEffect, useState } from 'react';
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
import { doc, getDoc, setDoc, serverTimestamp } from 'firebase/firestore';
import {
  auth,
  db,
  googleProvider,
  handleFirestoreError,
  OperationType,
} from '../services/firebase.ts';
import type { CarPingUser, LanguageCode, PrivateProfile } from '../types/index.ts';

interface AuthContextValue {
  firebaseUser: FirebaseUser | null;
  profile: CarPingUser | null;
  privateProfile: PrivateProfile | null;
  isAdmin: boolean;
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
  const [loading, setLoading] = useState(true);

  const loadUserRecords = async (fbUser: FirebaseUser) => {
    try {
      const idToken = await fbUser.getIdToken();
      const syncRes = await fetch('/api/auth/sync-session', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
      });
      if (syncRes.ok) {
        const syncData = (await syncRes.json()) as { isAdmin?: boolean };
        setIsAdmin(Boolean(syncData.isAdmin));
      } else {
        setIsAdmin(false);
      }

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
          role: 'owner',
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
        setProfile(userSnap.data() as CarPingUser);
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
          preferences: {
            inAppAlerts: true,
            emailAlerts: true,
            smsAlerts: false,
            whatsappAlerts: false,
          },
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
      if (fbUser) {
        await loadUserRecords(fbUser);
      } else {
        setProfile(null);
        setPrivateProfile(null);
        setIsAdmin(false);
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
    const cred = await createUserWithEmailAndPassword(auth, params.email, params.password);
    await updateProfile(cred.user, { displayName: params.fullName });
    await setDoc(doc(db, 'users', cred.user.uid), {
      userId: cred.user.uid,
      fullName: params.fullName,
      preferredLanguage: params.preferredLanguage,
      role: 'owner',
      accountStatus: 'active',
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    await setDoc(doc(db, 'privateProfiles', cred.user.uid), {
      userId: cred.user.uid,
      email: params.email,
      phone: params.phone,
      alternatePhone: '',
      whatsappNumber: params.phone,
      preferences: {
        inAppAlerts: true,
        emailAlerts: true,
        smsAlerts: false,
        whatsappAlerts: false,
      },
      privacySettings: {
        allowAnonymousMessages: true,
        allowMaskedCalls: false,
        enableEmergencyNotifications: true,
      },
      updatedAt: serverTimestamp(),
    });
    await sendEmailVerification(cred.user);
    await loadUserRecords(cred.user);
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
      await auth.currentUser.reload();
      setFirebaseUser(auth.currentUser);
      await loadUserRecords(auth.currentUser);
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
