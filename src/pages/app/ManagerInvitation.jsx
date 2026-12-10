import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import api from '../../utils/api';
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
  const [newAccount, setNewAccount] = useState(false);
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
  useEffect(() => {
    if (!token) {
      return;
    }
    if (!localStorage.getItem('token')) return;
    let alive = true;
    api
      .post('/manager-intelligence/invitations/inspect', { token })
      .then((r) => {
        if (alive) {
          setInvite(r.data);
          if (r.data.locale) setLanguage(r.data.locale);
        }
      })
      .catch((e) => {
        if (alive) setError(e.response?.data?.message || 'Invitation is unavailable');
      });
    return () => {
      alive = false;
    };
  }, [token]);
  const claim = async (event) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      await api.post('/manager-intelligence/invitations/claim', { token, password });
      setClaimed(true);
      setPassword('');
    } catch (e) {
      setError(e.response?.data?.message || 'Account setup was unsuccessful');
    } finally {
      setBusy(false);
    }
  };
  const respond = async (accept) => {
    setBusy(true);
    setError('');
    try {
      await api.post('/manager-intelligence/invitations/respond', { token, accept });
      sessionStorage.removeItem(KEY);
      sessionStorage.removeItem('signaltrue_invite_language');
      if (accept) navigate('/app/manager');
      else navigate('/dashboard');
    } catch (e) {
      setError(e.response?.data?.message || 'Could not update invitation');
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
        ) : !localStorage.getItem('token') ? (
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
            <Link
              to="/login"
              className="inline-block rounded-lg bg-slate-900 px-5 py-3 font-semibold text-white"
            >
              {tr('Sign in with work email', 'Logi sisse töömeiliga')}
            </Link>
            {!claimed && (
              <div className="border-t border-slate-200 pt-3">
                <button
                  type="button"
                  aria-expanded={newAccount}
                  aria-controls="manager-create-account"
                  className="font-semibold text-blue-800 underline"
                  onClick={() => setNewAccount((open) => !open)}
                >
                  {tr('First time? Create a password', 'Esimest korda siin? Loo parool')}
                </button>
                <form
                  id="manager-create-account"
                  hidden={!newAccount}
                  onSubmit={claim}
                  className="mt-3 space-y-3"
                >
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
            {language === 'et'
              ? error.includes('password')
                ? 'Kontrolli parooli. Parool peab olema vähemalt 12 märki pikk.'
                : 'Kutset ei saanud kasutada. Kontrolli, kas oled õige töömeiliga sisse logitud ja kutse veel kehtib.'
              : error}
          </p>
        )}
      </div>
    </main>
  );
}
