import Link from 'next/link';

export default function Home() {
  return (
    <main className="mx-auto max-w-3xl p-8 space-y-4">
      <h1 className="text-3xl font-extrabold">StageLedger</h1>
      <p className="text-slate-400">Web app for band admins, CAs and promoter magic-links. The mobile app is the primary product.</p>
      <Link className="inline-block rounded-xl bg-indigo-600 px-4 py-2 font-semibold" href="/tax-check">
        GST invoice calculator (for CA review)
      </Link>
    </main>
  );
}
