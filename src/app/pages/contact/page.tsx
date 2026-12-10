import type { Metadata } from 'next';
import { ContactForm } from '@/components/commerce/ContactForm';
import { getStoreSettings } from '@/lib/settings';
import { BUSINESS } from '@/lib/business';

/**
 * Contact.
 *
 * A static segment deliberately shadowing /pages/[handle]: the other policy
 * pages are database Pages rendered from stored HTML, which cannot carry an
 * interactive form. This one needs a real client component, so it is a route of
 * its own and the stored "contact" Page is no longer used.
 */

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: 'Contact us',
  description: 'Questions about an order, a product, or a delivery — send us a message.',
  alternates: { canonical: '/pages/contact' },
};

export default async function ContactPage() {
  const settings = await getStoreSettings();
  const supportEmail = settings.supportEmail || 'support@twintitanemporium.com';

  return (
    <article className="shell py-16 md:py-24">
      <header className="max-w-text">
        <hr className="rule-gold" />
        <h1 className="display-l mt-5">Contact us</h1>
        <p className="prose-measure mt-6 text-body text-greige">
          Questions about an order, a product, or a delivery? We reply to every message, usually
          within one business day.
        </p>
        <p className="prose-measure mt-3 text-body text-greige">
          Include your order number if you have one — it gets you an answer much faster.
        </p>
      </header>

      <div className="mt-10 grid gap-12 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <div className="max-w-2xl">
          <ContactForm supportEmail={supportEmail} />
        </div>

        {/*
          A form alone is not "how customers can interact with you".

          This page offered a box to type into and nothing else — no address,
          no company, no second route if the form fails. Google's Shopping
          review flagged the whole catalogue for Misrepresentation on
          10 December 2026, and the first thing its guidance asks for is a
          business a customer can see and reach. A contact page that cannot
          tell you who is on the other end is the clearest possible failure of
          that, and it is also simply worse for the customer.
        */}
        <aside className="space-y-8 border-t border-rule pt-8 lg:border-l lg:border-t-0 lg:pl-10 lg:pt-0">
          <div>
            <h2 className="label mb-3">Email</h2>
            <a href={`mailto:${supportEmail}`} className="link text-body">
              {supportEmail}
            </a>
            <p className="mt-2 text-label text-quiet">We reply within one business day.</p>
          </div>

          {settings.supportPhone && (
            <div>
              <h2 className="label mb-3">Phone</h2>
              <a
                href={`tel:${settings.supportPhone.replace(/\s/g, '')}`}
                className="link text-body"
              >
                {settings.supportPhone}
              </a>
            </div>
          )}

          <div>
            <h2 className="label mb-3">Store address</h2>
            <p className="text-body text-greige">{BUSINESS.legalName}</p>
            {BUSINESS.rcNumber && (
              <p className="mt-1 text-label text-quiet">
                RC {BUSINESS.rcNumber} · {BUSINESS.registrar}
              </p>
            )}
            <address className="mt-3 text-body not-italic text-greige">{BUSINESS.address}</address>
                        <p className="mt-3 text-label text-quiet">
              Our shop in Abeokuta. Online orders are delivered by courier rather than collected
              here.
            </p>
          </div>
        </aside>
      </div>
    </article>
  );
}
