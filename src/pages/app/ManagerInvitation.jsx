import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import api from '../../utils/api';
import { clearStoredSession } from '../../utils/authContext';
const KEY = 'signaltrue_manager_invite_token';
export default function ManagerInvitation() {
  const navigate = useNavigate();
  const [invite, setInvite] = useState(null),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const [language, setLanguage] = useState(() => {
    const hints = new URLSearchParams(window.location.hash.slice(1));
    const lang = hints.get('lang') || sessionStorage.getItem('signaltrue_invite_language');
    return lang === 'et' || (!lang && navigator.language.startsWith('et')) ? 'et' : 'en';
  });
  const tr = (en, et) => (language === 'et' ? et : en);
  const [password, setPassword] = useState('');
  const [claimed, setClaimed] = useState(false);
  const [loginEmail, setLoginEmail] = useState('');
  const [signedIn, setSignedIn] = useState(() => Boolean(localStorage.getItem('token')));
  const [step, setStep] = useState('checking');
  const [attempt, setAttempt] = useState(0);
  const [token] = useState(() => {
    const fragment = new URLSearchParams(window.location.hash.replace(/^#/, ''));
    const value = fragment.get('token');
    if (value) {
      sessionStorage.setItem(KEY, value);
      sessionStorage.setItem('signaltrue_invite_language', language);
      history.replaceState(null, '', window.location.pathname);
    }
    return value || sessionStorage.getItem(KEY) || '';
  });
  function forgetInvite() {
    sessionStorage.removeItem(KEY);
    sessionStorage.removeItem('signaltrue_invite_language');
  }
  function switchAccount() {
    clearStoredSession();
    localStorage.removeItem('impersonation_token');
    localStorage.removeItem('impersonation_org');
    setSignedIn(false);
    setError('');
    setInvite(null);
    setStep('checking');
  }
  useEffect(() => {
    if (!token) return;
    let alive = true;
    async function check() {
      try {
        if (signedIn) {
          try {
            const { data } = await api.post('/manager-intelligence/invitations/inspect', { token });
            if (!alive) return;
            setInvite(data);
            if (data.locale) setLanguage(data.locale);
            setStep('accept');
            return;
          } catch (e) {
            if (!alive) return;
            if (e.response?.status === 401) {
              switchAccount();
              return;
            }
            if (e.response?.status !== 403) throw e;
          }
        }
        const { data } = await api.post('/manager-intelligence/invitations/entry', { token });
        if (!alive) return;
        setStep(signedIn ? 'wrong-account' : data.needsPassword ? 'setup' : 'login');
      } catch (e) {
        if (!alive) return;
        if (e.response?.status === 403) {
          forgetInvite();
          setStep('unavailable');
        } else setStep('retry');
      }
    }
    check();
    return () => {
      alive = false;
    };
  }, [token, signedIn, attempt]);
  const claim = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const response = await api.post('/manager-intelligence/invitations/claim', {
        token,
        password,
      });
      setLoginEmail(response.data.email || '');
      setStep('login');
      setClaimed(true);
      setPassword('');
    } catch (e) {
      if (e.response?.status === 409) {
        setStep('login');
        setPassword('');
      } else if (e.response?.status === 403) {
        forgetInvite();
        setStep('unavailable');
      } else
        setError(
          tr('Account setup failed. Please try again.', 'Konto loomine ebaõnnestus. Proovi uuesti.')
        );
    } finally {
      setBusy(false);
    }
  };
  const respond = async (accept) => {
    setBusy(true);
    setError('');
    try {
      await api.post('/manager-intelligence/invitations/respond', { token, accept });
      forgetInvite();
      if (accept) navigate('/app/manager');
      else navigate('/dashboard');
    } catch (e) {
      if ([401, 403, 409].includes(e.response?.status)) {
        setInvite(null);
        setStep('checking');
        setSignedIn(Boolean(localStorage.getItem('token')));
        setAttempt((v) => v + 1);
      } else
        setError(
          tr(
            'Could not update invitation. Try again.',
            'Kutse kinnitamine ebaõnnestus. Proovi uuesti.'
          )
        );
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="min-h-screen bg-slate-50 px-4 py-8 sm:px-6">
      <div className="mx-auto mt-4 max-w-xl rounded-xl border border-slate-200 bg-white p-5 shadow-sm sm:mt-12 sm:p-8">
        <p className="text-xs font-bold tracking-widest text-blue-700">
          {tr('SIGNALTRUE · TEAM ACCESS', 'SIGNALTRUE · TIIMIJUHI LIGIPÄÄS')}
        </p>
        <h1 className="mt-4 text-2xl font-extrabold">
          {tr('Your team insights invitation', 'Kutse tiimi töömustrite vaatamiseks')}
        </h1>
        {!token ? (
          <p className="mt-4 text-sm text-slate-600">
            {tr(
              'This invitation link is missing. Ask HR to send a new invitation.',
              'Kutse link puudub. Palu personalijuhil saata uus kutse.'
            )}
          </p>
        ) : step === 'wrong-account' ? (
          <section className="mt-4 space-y-4">
            <p role="alert">
              {tr(
                'You are signed in with a different account. Switch accounts to continue with the address this invitation was sent to.',
                'Oled sisse logitud teise kontoga. Jätkamiseks vaheta kontot ja kasuta töömeili, kuhu kutse saabus.'
              )}
            </p>
            <button
              type="button"
              className="rounded-lg bg-slate-900 px-5 py-3 font-semibold text-white"
              onClick={switchAccount}
            >
              {tr('Switch account and continue', 'Vaheta kontot ja jätka')}
            </button>
            <button
              type="button"
              className="block underline"
              onClick={() => {
                forgetInvite();
                navigate('/dashboard', { replace: true });
              }}
            >
              {tr('Keep current account and exit', 'Jätka praeguse kontoga ja sulge kutse')}
            </button>
          </section>
        ) : step === 'unavailable' ? (
          <p role="alert" className="mt-4">
            {tr(
              'This invitation is no longer available. Open the latest link or ask HR for a new one.',
              'See kutse ei kehti enam. Ava uusim kutse või palu personalijuhil saata uus kutse.'
            )}
          </p>
        ) : step === 'retry' ? (
          <button
            type="button"
            className="mt-4 underline"
            onClick={() => {
              setStep('checking');
              setAttempt((v) => v + 1);
            }}
          >
            {tr(
              'Could not check the invitation. Retry',
              'Kutset ei saanud kontrollida. Proovi uuesti'
            )}
          </button>
        ) : step === 'setup' || step === 'login' ? (
          <div className="mt-4 space-y-4">
            <p className="text-sm font-semibold text-slate-700">
              {tr(
                'Step 1 of 2 · Set up access or sign in',
                '1. samm 2-st · Loo konto või logi sisse'
              )}
            </p>
            {claimed ? (
              <p role="status" className="rounded-lg bg-green-50 p-4 text-sm">
                {tr(
                  'Your account is ready. Sign in with your work email and new password. We’ll bring you back to accept the invitation.',
                  'Konto on valmis. Logi töömeili ja uue parooliga sisse. Seejärel avaneb kutse kinnitamiseks uuesti.'
                )}
              </p>
            ) : (
              <p className="text-sm">
                {tr(
                  'Use the work email address that received this invitation.',
                  'Kasuta sama töömeili, kuhu see kutse saadeti.'
                )}
              </p>
            )}
            {step === 'login' && (
              <Link
                to="/login"
                state={{ invitedEmail: loginEmail }}
                className="inline-block rounded-lg bg-slate-900 px-5 py-3 font-semibold text-white"
              >
                {tr('Sign in with work email', 'Logi sisse töömeiliga')}
              </Link>
            )}
            {step === 'setup' && (
              <div className="border-t border-slate-200 pt-3">
                <h2 className="font-semibold">
                  {tr('Create a password for this invitation', 'Loo kutse jaoks parool')}
                </h2>
                <form onSubmit={claim} className="mt-3 space-y-3">
                  <label className="block text-sm font-semibold">
                    {tr(
                      'New password for your invited company account',
                      'Uus parool töömeiliga seotud kontole'
                    )}
                    <input
                      type="password"
                      autoComplete="new-password"
                      minLength={12}
                      maxLength={128}
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="mt-2 block w-full rounded-lg border p-3"
                    />
                  </label>
                  <p className="text-sm">
                    {tr('Use 12 to 128 characters.', 'Parool peab olema 12–128 märki pikk.')}
                  </p>
                  <button
                    type="submit"
                    disabled={busy || password.length < 12}
                    className="rounded-lg border px-4 py-2 text-sm font-bold disabled:opacity-50"
                  >
                    {tr('Create account', 'Loo konto')}
                  </button>
                </form>
              </div>
            )}
          </div>
        ) : invite ? (
          <div className="mt-5 space-y-4">
            <p className="text-sm font-semibold text-slate-700">
              {tr(
                'Step 2 of 2 · Accept your team invitation',
                '2. samm 2-st · Võta tiimi kutse vastu'
              )}
            </p>
            <p>
              {tr(
                'You have been invited to view aggregate work patterns for',
                'Sind kutsuti vaatama järgmise tiimi koondandmeid:'
              )}{' '}
              <strong>{invite.teamName}</strong>.
            </p>
            <p className="rounded-lg bg-blue-50 p-4 text-sm">
              {invite.purpose}. {invite.restrictions}.{' '}
              {tr(
                'Email subscription is separate from access permissions.',
                'E-posti tellimust saab eraldi muuta.'
              )}
            </p>
            <p className="text-sm text-slate-600">
              {tr('Invitation expires', 'Kutse kehtib kuni')}{' '}
              {new Date(invite.expiresAt).toLocaleDateString(language === 'et' ? 'et-EE' : 'en-GB')}
              . {tr('Terms version', 'Tingimuste versioon')}: {invite.termsVersion}.
            </p>
            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                disabled={busy}
                onClick={() => respond(true)}
                className="rounded-lg bg-slate-900 px-5 py-3 font-bold text-white"
              >
                {tr('Accept scoped access', 'Võta kutse vastu')}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => respond(false)}
                className="rounded-lg border border-slate-200 px-5 py-3 font-bold"
              >
                {tr('Decline', 'Keeldu kutsest')}
              </button>
            </div>
          </div>
        ) : !error ? (
          <p role="status" className="mt-4 text-sm text-slate-600">
            {tr('Verifying invitation…', 'Kontrollin kutset…')}
          </p>
        ) : null}
        {error && (
          <p role="alert" className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
            {error}
          </p>
        )}
      </div>
    </main>
  );
}
