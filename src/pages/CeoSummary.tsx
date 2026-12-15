import React from 'react';
import { Link } from 'react-router-dom';

// The URL may contain an old bearer token. Do not fetch it, render it, or
// forward it to the login form. Opening a current brief requires a fresh role check.
export default function CeoSummary() {
  const et = navigator.language.toLowerCase().startsWith('et');
  return (
    <main
      className="mx-auto my-16 max-w-xl rounded-2xl bg-white p-8 text-slate-950"
      lang={et ? 'et' : 'en'}
    >
      <p className="font-semibold text-teal-800">SignalTrue</p>
      <h1 className="mt-4 text-2xl font-bold">{et ? 'Juhtkonna kokkuvõte' : 'Executive brief'}</h1>
      <p className="my-4">
        {et
          ? 'See varasem jagamislink ei kuva enam andmeid. Oma organisatsiooni praeguse kokkuvõtte vaatamiseks logi sisse vastava ligipääsuga kontoga.'
          : 'This older share link no longer displays report data. Sign in with an authorised account to view the current brief for your organisation.'}
      </p>
      <Link
        replace
        rel="noreferrer"
        className="font-semibold text-teal-800 underline"
        to="/app/executive-summary"
      >
        {et ? 'Ava praegune kokkuvõte' : 'Open the current brief'}
      </Link>
    </main>
  );
}
