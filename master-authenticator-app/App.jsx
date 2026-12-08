import React, { useState, useEffect, useRef } from 'react';
import { 
  StyleSheet, 
  Text, 
  View, 
  StatusBar, 
  TouchableOpacity, 
  Dimensions,
  Animated,
  Easing,
  AppState,
  Platform,
  TextInput
} from 'react-native';
import { SafeAreaProvider, SafeAreaView, initialWindowMetrics } from 'react-native-safe-area-context';
import * as LocalAuthentication from 'expo-local-authentication';
import { getDailyUserId, getAuthenticatorCode, getRemainingSeconds } from './src/utils/cryptoTotp';
import { getEnrolledSecret, saveEnrolledCredentials } from './src/utils/secureStorage';
import { authenticateWithPasskey, registerPasskey } from './src/utils/localAuthWeb';

function getApiBase() {
  if (Platform.OS === 'web') {
    const fromVite = typeof import.meta !== 'undefined' ? import.meta.env?.VITE_API_URL : undefined;
    return (fromVite || '/api').replace(/\/$/, '');
  }
  const fromExpo = typeof process !== 'undefined' ? process.env?.EXPO_PUBLIC_BACKEND_URL : undefined;
  return (fromExpo || '').replace(/\/$/, '');
}

const { width } = Dimensions.get('window');

export default function App() {
  const [enrolledSecret, setEnrolledSecret] = useState(null);
  const [dailyUserId, setDailyUserId] = useState('UNCONFIGURED');
  const [authCode, setAuthCode] = useState('-----');
  const [remainingSec, setRemainingSec] = useState(getRemainingSeconds());
  const [copied, setCopied] = useState(false);
  const [isUnlocked, setIsUnlocked] = useState(false);
  const [isAuthenticating, setIsAuthenticating] = useState(false);
  const [authError, setAuthError] = useState('');
  const [enrollToken, setEnrollToken] = useState('');
  const [enrollBackendUrl, setEnrollBackendUrl] = useState(getApiBase());
  const [enrollStatus, setEnrollStatus] = useState('');
  const [webSessionToken, setWebSessionToken] = useState('');
  const [webStatus, setWebStatus] = useState('');

  const appState = useRef(AppState.currentState);

  // Animation Refs
  const fadeAnim = useRef(new Animated.Value(0)).current;
  const scaleAnim = useRef(new Animated.Value(0.92)).current;
  const lockPulse = useRef(new Animated.Value(1)).current;

  // Auto-lock / Auto-logout EVERY TIME the user minimizes, switches app, or locks phone screen
  useEffect(() => {
    const subscription = AppState.addEventListener('change', nextAppState => {
      if (appState.current.match(/active/) && nextAppState.match(/inactive|background/)) {
        // Auto-Lock immediately on background / minimize and clear secret from memory
        setIsUnlocked(false);
        setEnrolledSecret(null);
      }
      appState.current = nextAppState;
    });

    return () => {
      subscription.remove();
    };
  }, []);

  // Pulse animation for locked fingerprint button
  useEffect(() => {
    if (!isUnlocked) {
      Animated.loop(
        Animated.sequence([
          Animated.timing(lockPulse, {
            toValue: 1.1,
            duration: 1000,
            useNativeDriver: true,
            easing: Easing.ease
          }),
          Animated.timing(lockPulse, {
            toValue: 1,
            duration: 1000,
            useNativeDriver: true,
            easing: Easing.ease
          })
        ])
      ).start();
    }
  }, [isUnlocked]);

  // Reveal animation when unlocked
  const triggerRevealAnimation = () => {
    fadeAnim.setValue(0);
    scaleAnim.setValue(0.92);
    Animated.parallel([
      Animated.timing(fadeAnim, {
        toValue: 1,
        duration: 600,
        useNativeDriver: true,
        easing: Easing.out(Easing.back(1.5))
      }),
      Animated.spring(scaleAnim, {
        toValue: 1,
        friction: 6,
        tension: 40,
        useNativeDriver: true
      })
    ]).start();
  };

  // Fail-closed biometric / device credential authentication
  const authenticateUser = async () => {
    setIsAuthenticating(true);
    setAuthError('');
    try {
      if (Platform.OS === 'web') {
        setIsUnlocked(false);
        setAuthError('Use WebAuthn Passkey authentication below.');
        return;
      }

      const hasHardware = await LocalAuthentication.hasHardwareAsync();
      const isEnrolled = await LocalAuthentication.isEnrolledAsync();

      if (!hasHardware || !isEnrolled) {
        setIsUnlocked(false);
        setAuthError('Device lock/biometrics not enrolled. Enable screen lock to access authenticator.');
        return;
      }

      const result = await LocalAuthentication.authenticateAsync({
        promptMessage: 'Unlock Master Authenticator',
        fallbackLabel: 'Use System Pattern / PIN',
        cancelLabel: 'Cancel',
        disableDeviceFallback: false
      });

      if (result.success) {
        const storedSecret = await getEnrolledSecret();
        setEnrolledSecret(storedSecret);
        if (storedSecret) {
          setDailyUserId(getDailyUserId(storedSecret));
          setAuthCode(getAuthenticatorCode(storedSecret));
        }
        setIsUnlocked(true);
        triggerRevealAnimation();
      } else {
        setIsUnlocked(false);
        setEnrolledSecret(null);
        setAuthError('Authentication failed or cancelled.');
      }
    } catch (error) {
      setIsUnlocked(false);
      setEnrolledSecret(null);
      setAuthError('Biometric verification error. App remains locked.');
    } finally {
      setIsAuthenticating(false);
    }
  };

  const handleEnrollDevice = async () => {
    setEnrollStatus('Requesting enrollment challenge...');
    try {
      const apiBase = enrollBackendUrl.replace(/\/$/, '');
      if (!apiBase || !enrollToken.trim()) {
        setEnrollStatus('Backend URL and Master Admin session token are required.');
        return;
      }
      const chRes = await fetch(`${apiBase}/auth/master-admin/enroll/challenge`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${enrollToken.trim()}`
        }
      });
      const chData = await chRes.json();
      if (!chRes.ok || !chData.challenge) {
        setEnrollStatus(chData.message || 'Failed to obtain enrollment challenge.');
        return;
      }

      const compRes = await fetch(`${apiBase}/auth/master-admin/enroll/complete`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${enrollToken.trim()}`
        },
        body: JSON.stringify({ challenge: chData.challenge, deviceName: 'Android Master Authenticator' })
      });
      const compData = await compRes.json();
      if (!compRes.ok || !compData.secret || !compData.deviceId) {
        setEnrollStatus(compData.message || 'Enrollment failed.');
        return;
      }

      await saveEnrolledCredentials(compData.deviceId, compData.secret);
      setEnrolledSecret(compData.secret);
      setDailyUserId(getDailyUserId(compData.secret));
      setAuthCode(getAuthenticatorCode(compData.secret));
      setEnrollToken('');
      setEnrollStatus('Device enrolled in Android Keystore.');
    } catch (err) {
      setEnrollStatus(err.message || 'Enrollment error');
    }
  };

  const handleWebPasskeyAuth = async () => {
    setIsAuthenticating(true);
    setWebStatus('Verifying WebAuthn passkey...');
    try {
      const data = await authenticateWithPasskey(getApiBase());
      setWebSessionToken(data.token || '');
      setWebStatus('Passkey verified by server (10m Master Admin session issued).');
    } catch (err) {
      setWebStatus(err.message || 'Passkey verification failed.');
    } finally {
      setIsAuthenticating(false);
    }
  };

  const handleWebPasskeyRegister = async () => {
    setIsAuthenticating(true);
    setWebStatus('Registering passkey...');
    try {
      const token = webSessionToken.trim() || enrollToken.trim();
      if (!token) {
        setWebStatus('Provide a Master Admin session token to register a passkey.');
        return;
      }
      await registerPasskey(getApiBase(), token, 'Master Web Passkey');
      setWebStatus('Passkey registered and stored on server.');
    } catch (err) {
      setWebStatus(err.message || 'Passkey registration failed.');
    } finally {
      setIsAuthenticating(false);
    }
  };

  useEffect(() => {
    if (Platform.OS !== 'web') {
      authenticateUser();
    }
  }, []);

  useEffect(() => {
    const timer = setInterval(() => {
      const sec = getRemainingSeconds();
      setRemainingSec(sec);
      if (isUnlocked && enrolledSecret) {
        setAuthCode(getAuthenticatorCode(enrolledSecret));
        setDailyUserId(getDailyUserId(enrolledSecret));
      }
    }, 1000);

    return () => clearInterval(timer);
  }, [isUnlocked, enrolledSecret]);

  const handleCopy = () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(authCode);
      }
    } catch (e) {
      console.warn('Copy failed:', e);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const handleLockApp = () => {
    setIsUnlocked(false);
    setEnrolledSecret(null);
  };

  // Progress Bar Percentage (60 seconds max)
  const progressPct = (remainingSec / 60) * 100;
  const formattedTime = `00:${remainingSec < 10 ? '0' : ''}${remainingSec}`;

  return (
    <SafeAreaProvider initialMetrics={initialWindowMetrics} style={{ flex: 1, backgroundColor: '#0B0F19', minHeight: '100vh', width: '100%' }}>
      <SafeAreaView style={styles.container}>
        <StatusBar barStyle="light-content" backgroundColor="#0B0F19" />

        {/* Header */}
        <View style={styles.header}>
          <Text style={styles.headerTitle}>MASTER AUTHENTICATOR</Text>
          <Text style={styles.headerSubtitle}>TRACKNOW SECURITY KEEPER</Text>
        </View>

      {Platform.OS === 'web' ? (
        <View style={styles.card}>
          <View style={styles.accountBadge}>
            <Text style={styles.accountText}>WEBAUTHN PASSKEY AUTHENTICATION</Text>
          </View>
          <TouchableOpacity
            style={styles.unlockButton}
            onPress={handleWebPasskeyAuth}
            activeOpacity={0.8}
            disabled={isAuthenticating}
          >
            <Text style={styles.unlockBtnText}>
              {isAuthenticating ? 'VERIFYING PASSKEY...' : 'SIGN IN WITH PASSKEY'}
            </Text>
          </TouchableOpacity>
          <TextInput
            style={{ width: '100%', color: '#E2E8F0', borderColor: 'rgba(255,255,255,0.15)', borderWidth: 1, borderRadius: 10, padding: 10, marginTop: 10 }}
            placeholder="Master Admin JWT (for passkey registration)"
            placeholderTextColor="#64748B"
            value={enrollToken}
            onChangeText={setEnrollToken}
            secureTextEntry
          />
          <TouchableOpacity style={styles.fallbackButton} onPress={handleWebPasskeyRegister} disabled={isAuthenticating}>
            <Text style={styles.fallbackText}>Register New Passkey</Text>
          </TouchableOpacity>
          {webStatus ? <Text style={{ color: '#94A3B8', fontSize: 12, marginTop: 10, textAlign: 'center' }}>{webStatus}</Text> : null}
        </View>
      ) : !isUnlocked ? (
        /* Hidden / Locked Screen State with Masked Codes */
        <View style={styles.card}>
          <View style={[styles.accountBadge, { borderColor: '#F59E0B', backgroundColor: 'rgba(245, 158, 11, 0.15)' }]}>
            <Text style={[styles.accountText, { color: '#F59E0B' }]}>🔒 CODES HIDDEN & ENCRYPTED</Text>
          </View>

          {/* Masked Daily User ID Placeholder */}
          <View style={[styles.dailyIdContainer, { opacity: 0.5 }]}>
            <Text style={styles.dailyIdLabel}>6-DIGIT DAILY USER ID</Text>
            <Text style={[styles.dailyIdValue, { letterSpacing: 6 }]}>••••••</Text>
          </View>

          {/* Masked Authenticator Code Placeholder */}
          <View style={[styles.codeContainer, { opacity: 0.35, backgroundColor: 'rgba(255, 255, 255, 0.03)' }]}>
            <Text style={[styles.codeText, { color: '#94A3B8', letterSpacing: 10 }]}>•••••</Text>
            <Text style={styles.copyHint}>UNAUTHENTICATED</Text>
          </View>

          {authError ? <Text style={{ color: '#F87171', fontSize: 12, marginBottom: 8, textAlign: 'center' }}>{authError}</Text> : null}

          {/* Animated Interactive Fingerprint / Pattern Unlock Button */}
          <TouchableOpacity 
            style={styles.unlockButton} 
            onPress={authenticateUser}
            activeOpacity={0.8}
            disabled={isAuthenticating}
          >
            <Animated.View style={{ transform: [{ scale: lockPulse }] }}>
              <Text style={{ fontSize: 38, marginBottom: 4 }}>👆</Text>
            </Animated.View>
            <Text style={styles.unlockBtnText}>
              {isAuthenticating ? 'VERIFYING BIOMETRICS...' : 'SCAN FINGERPRINT / PATTERN'}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity style={styles.fallbackButton} onPress={authenticateUser}>
            <Text style={styles.fallbackText}>Use Device Pattern, PIN or Password</Text>
          </TouchableOpacity>
        </View>
      ) : !enrolledSecret ? (
        <View style={styles.card}>
          <View style={[styles.accountBadge, { borderColor: '#F59E0B', backgroundColor: 'rgba(245, 158, 11, 0.15)' }]}>
            <Text style={[styles.accountText, { color: '#F59E0B' }]}>DEVICE NOT ENROLLED</Text>
          </View>
          <TextInput
            style={{ width: '100%', color: '#E2E8F0', borderColor: 'rgba(255,255,255,0.15)', borderWidth: 1, borderRadius: 10, padding: 10, marginTop: 10 }}
            placeholder="Backend API URL (https://.../api)"
            placeholderTextColor="#64748B"
            value={enrollBackendUrl}
            onChangeText={setEnrollBackendUrl}
          />
          <TextInput
            style={{ width: '100%', color: '#E2E8F0', borderColor: 'rgba(255,255,255,0.15)', borderWidth: 1, borderRadius: 10, padding: 10, marginTop: 10 }}
            placeholder="Master Admin JWT"
            placeholderTextColor="#64748B"
            value={enrollToken}
            onChangeText={setEnrollToken}
            secureTextEntry
          />
          <TouchableOpacity style={styles.unlockButton} onPress={handleEnrollDevice}>
            <Text style={styles.unlockBtnText}>ENROLL ANDROID KEYSTORE</Text>
          </TouchableOpacity>
          {enrollStatus ? <Text style={{ color: '#94A3B8', fontSize: 12, marginTop: 8, textAlign: 'center' }}>{enrollStatus}</Text> : null}
        </View>
      ) : (
        /* Unlocked Revealed State with Glow Animation */
        <Animated.View style={[styles.card, { opacity: fadeAnim, transform: [{ scale: scaleAnim }] }]}>
          {/* Account Label */}
          <View style={styles.accountBadge}>
            <Text style={styles.accountText}>MASTER ADMIN (UNLOCKED)</Text>
          </View>

          {/* Daily User ID Section */}
          <View style={styles.dailyIdContainer}>
            <Text style={styles.dailyIdLabel}>6-DIGIT DAILY USER ID (CHANGES DAILY)</Text>
            <Text style={styles.dailyIdValue}>{dailyUserId}</Text>
          </View>

          {/* Dynamic Authenticator Code Display */}
          <TouchableOpacity style={styles.codeContainer} onPress={handleCopy} activeOpacity={0.8}>
            <Text style={styles.codeText}>{authCode}</Text>
            <Text style={styles.copyHint}>{copied ? '✓ COPIED TO CLIPBOARD' : 'TAP TO COPY CODE'}</Text>
          </TouchableOpacity>

          {/* Expiry Subtitle */}
          <Text style={styles.expiryText}>Changes every 1 min</Text>

          {/* Timer Progress Bar */}
          <View style={styles.progressContainer}>
            <View style={styles.trackBar}>
              <View style={[styles.fillBar, { width: `${progressPct}%` }]} />
            </View>
            <Text style={styles.timerText}>{formattedTime}</Text>
          </View>

          {/* Lock / Logout Button */}
          <TouchableOpacity 
            style={styles.reLockBtn} 
            onPress={handleLockApp}
          >
            <Text style={{ color: '#F59E0B', fontSize: 11, fontWeight: '700', letterSpacing: 1 }}>
              🔒 HIDE & LOGOUT NOW
            </Text>
          </TouchableOpacity>
        </Animated.View>
      )}

      {/* Footer Info */}
      <View style={styles.footer}>
        <Text style={styles.footerText}>🔐 Hardware-Encrypted Master Key Synchronization</Text>
      </View>
    </SafeAreaView>
  </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    width: '100%',
    backgroundColor: '#0B0F19',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 30,
    paddingHorizontal: 16
  },
  header: {
    alignItems: 'center',
    marginTop: 10
  },
  headerTitle: {
    color: '#FFFFFF',
    fontSize: 20,
    fontWeight: '800',
    letterSpacing: 2
  },
  headerSubtitle: {
    color: '#64748B',
    fontSize: 12,
    fontWeight: '600',
    letterSpacing: 1,
    marginTop: 4
  },
  card: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: '#111827',
    borderRadius: 24,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.08)',
    padding: 28,
    alignItems: 'center',
    elevation: 8,
    marginVertical: 20
  },
  unlockButton: {
    backgroundColor: 'rgba(99, 102, 241, 0.15)',
    borderColor: 'rgba(99, 102, 241, 0.4)',
    borderWidth: 1.5,
    borderRadius: 20,
    paddingVertical: 20,
    paddingHorizontal: 24,
    alignItems: 'center',
    width: '100%',
    marginVertical: 14
  },
  unlockBtnText: {
    color: '#818CF8',
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 1,
    marginTop: 4
  },
  accountBadge: {
    backgroundColor: 'rgba(99, 102, 241, 0.15)',
    borderColor: 'rgba(99, 102, 241, 0.3)',
    borderWidth: 1,
    paddingHorizontal: 16,
    paddingVertical: 6,
    borderRadius: 20,
    marginBottom: 16
  },
  accountText: {
    color: '#818CF8',
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 1
  },
  dailyIdContainer: {
    alignItems: 'center',
    marginBottom: 20,
    backgroundColor: 'rgba(255, 255, 255, 0.03)',
    paddingHorizontal: 20,
    paddingVertical: 10,
    borderRadius: 12,
    width: '100%'
  },
  dailyIdLabel: {
    color: '#64748B',
    fontSize: 10,
    fontWeight: '700',
    letterSpacing: 1,
    marginBottom: 4
  },
  dailyIdValue: {
    color: '#38BDF8',
    fontSize: 18,
    fontWeight: '800',
    letterSpacing: 1.5,
    fontFamily: 'monospace'
  },
  codeContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(6, 182, 212, 0.08)',
    borderColor: 'rgba(6, 182, 212, 0.25)',
    borderWidth: 1.5,
    paddingVertical: 18,
    paddingHorizontal: 30,
    borderRadius: 16,
    width: '100%',
    marginBottom: 12
  },
  codeText: {
    color: '#06B6D4',
    fontSize: 42,
    fontWeight: '900',
    letterSpacing: 8,
    fontFamily: 'monospace'
  },
  copyHint: {
    color: '#64748B',
    fontSize: 10,
    fontWeight: '700',
    marginTop: 6,
    letterSpacing: 1
  },
  expiryText: {
    color: '#94A3B8',
    fontSize: 13,
    fontWeight: '500',
    marginBottom: 24
  },
  progressContainer: {
    width: '100%',
    alignItems: 'center'
  },
  trackBar: {
    width: '100%',
    height: 8,
    backgroundColor: 'rgba(255, 255, 255, 0.06)',
    borderRadius: 4,
    overflow: 'hidden',
    marginBottom: 10
  },
  fillBar: {
    height: '100%',
    backgroundColor: '#06B6D4',
    borderRadius: 4
  },
  timerText: {
    color: '#38BDF8',
    fontSize: 15,
    fontWeight: '700',
    fontFamily: 'monospace'
  },
  fallbackButton: {
    paddingVertical: 6,
    paddingHorizontal: 16
  },
  fallbackText: {
    color: '#38BDF8',
    fontSize: 12,
    fontWeight: '600',
    textDecorationLine: 'underline'
  },
  reLockBtn: {
    marginTop: 18,
    paddingVertical: 8,
    paddingHorizontal: 16,
    borderRadius: 8,
    backgroundColor: 'rgba(245, 158, 11, 0.1)',
    borderWidth: 1,
    borderColor: 'rgba(245, 158, 11, 0.3)'
  },
  footer: {
    marginBottom: 10
  },
  footerText: {
    color: '#475569',
    fontSize: 12,
    fontWeight: '600'
  }
});
