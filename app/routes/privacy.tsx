import type { LoaderFunctionArgs, MetaFunction } from "react-router";
import { useLoaderData } from "react-router";
import { RETENTION } from "../lib/retention.server";
import { senderIdentity } from "../lib/email.server";
import { publicHostRedirect } from "../lib/tools/host.server";
import { pageMeta } from "../lib/tools/seo";
import { PRIVACY_UPDATED } from "../lib/tools/site";
import { formatUpdated } from "../lib/tools/format";
import { SiteFooter } from "../components/site-footer";

// Public privacy policy (also used for the Shopify App Store listing and the data protection form).
// After a real change, update PRIVACY_UPDATED in app/lib/tools/site.ts (shown below and in the sitemap).

export const meta: MetaFunction = () =>
  pageMeta({
    path: "/privacy",
    title: "Rank with Ross privacy policy",
    description: "What data Rank with Ross collects and why, how long we keep it, and who helps us run Rank with Ross, its free product check and its free tools.",
    image: "/og/home.png",
    imageAlt: "A small clay shop with a star in a speech bubble above it",
  });

export const loader = async ({ request }: LoaderFunctionArgs) => {
  // One public address: www and the Railway address send visitors to https://rankwithross.com.au.
  const moved = publicHostRedirect(request);
  if (moved) throw moved;
  return privacyData();
};

const privacyData = () => ({
  contact: process.env.SUPPORT_EMAIL ?? null,
  // Who runs Rank with Ross (GEO_LEGAL_NAME, GEO_ABN, GEO_POSTAL_ADDRESS): the same words as every email's footer.
  owner: (({ legalName, abn, postal }) => (legalName ? { legalName, abn, postal } : null))(senderIdentity()),
  inactiveYears: Math.round(RETENTION.inactiveSubscriberMonths / 12),
  visitIdDays: RETENTION.visitIdDays,
  uninstalledDays: RETENTION.uninstalledDays,
  publicCheckDays: RETENTION.publicCheckDays,
  checkIpHours: RETENTION.checkIpHours,
  reportEmailDays: RETENTION.reportEmailDays,
  unsubscribedDays: RETENTION.unsubscribedDays,
  waitlistMonths: RETENTION.waitlistMonths,
  giveawayMonths: RETENTION.giveawayMonths,
  bookVisitorDays: RETENTION.bookVisitorDays,
  callMonths: RETENTION.callMonths,
  heatmapMonths: RETENTION.heatmapMonths,
});

const page = { maxWidth: 720, margin: "0 auto", padding: "48px 20px 80px", fontFamily: "Inter, system-ui, sans-serif", color: "#30313d", lineHeight: 1.7 };
const h2 = { fontSize: 20, margin: "36px 0 8px", color: "#0b0c2b" };

export default function Privacy() {
  return (
    <>
      <PrivacyText />
      {/* The same footer as the free tools and the check pages: every free tool, the hub and the main site. */}
      <SiteFooter />
    </>
  );
}

function PrivacyText() {
  const { contact, owner, inactiveYears, visitIdDays, uninstalledDays, publicCheckDays, checkIpHours, reportEmailDays, unsubscribedDays, waitlistMonths, giveawayMonths, bookVisitorDays, callMonths, heatmapMonths } =
    useLoaderData<typeof loader>();
  return (
    <main style={page}>
      <h1 style={{ fontSize: 34, color: "#0b0c2b", marginBottom: 4 }}>Rank with Ross privacy policy</h1>
      <p style={{ color: "#707075", marginTop: 0 }}>Last updated {formatUpdated(PRIVACY_UPDATED)}</p>

      <p>
        Rank with Ross is a Shopify app. It shows store owners how AI apps (like ChatGPT, Gemini and Perplexity) recommend their
        store. It suggests fixes and shows which sales came from AI. This page explains what data we use, why we use it,
        and how we keep it safe.
      </p>
      {owner ? (
        <p>
          Rank with Ross is run by {owner.legalName}
          {owner.abn ? ` (ABN ${owner.abn})` : ""}
          {owner.postal ? `, ${owner.postal}` : ""}.
        </p>
      ) : null}

      <h2 style={h2}>What we collect</h2>
      <ul>
        <li>
          <b>Your store details:</b> shop name, web address, plan, and your products (titles, descriptions, types, tags,
          prices and images). We use them to write questions and fixes.
        </li>
        <li>
          <b>Orders that came from AI:</b> the order number, total, currency, product names and amounts. We also keep
          where the visit came from (the site that sent it, the first page and the utm tags), which shows it came from
          AI. And we keep daily totals of orders and visits, so we can show AI as a share of your sales.
        </li>
        <li>
          <b>Visits from AI:</b> our web pixel records visits that come from an AI app, but only when the shopper agrees
          to analytics cookies. It records the site that sent the visit, the page address with its utm tags, and a
          scrambled (hashed) browser id. We use that id only to avoid counting the same visit twice.
        </li>
      </ul>
      <p>
        <b>We never collect your customers&apos; names, email addresses, phone numbers or addresses.</b> We don&apos;t sell
        any data. We never use one store&apos;s data for another store.
      </p>

      <h2 style={h2}>Free product check</h2>
      <p>
        Anyone can check a product on our website without installing Rank with Ross. To run the check, we send the text of that
        public product page to Claude (Anthropic). We send the questions to ChatGPT, Gemini and Perplexity through our
        data provider. We keep the product link, what we read from the page and the AI answers, and delete them after{" "}
        {publicCheckDays} days. We also keep a scrambled (hashed) copy of your IP address, so we can limit how many free
        checks one person runs. We delete it after {checkIpHours === 24 ? "a day" : `${checkIpHours} hours`}.
      </p>
      <p>
        Each report has its own link that isn&apos;t listed anywhere. But anyone you share the link with can see the
        report.
      </p>
      <p>
        <b>If you ask for the full report by email:</b> we keep your email address, the words you agreed to and when,
        and which report you asked for. That&apos;s so we can email you that report (a PDF) once. If you also tick the
        box for tips, and then confirm from that email, we send you tips now and then on getting recommended by AI. We
        never put you on the tips list without both steps. Every email has an unsubscribe link. You can also reply to
        any email to stop them.
      </p>
      <p>
        We delete your address, and our record of the reports we emailed you, in one of two cases. One:{" "}
        {unsubscribedDays} days after you unsubscribe (counted from your last request). Two: {inactiveYears} years after
        you last asked for a report or clicked a link in our emails. After that, we keep only a scrambled code (a hash)
        of an address that unsubscribed. That way we never email it tips again by mistake. We also keep a record of each
        report we emailed, with a scrambled (hashed) IP address for a day. This limits how many reports one person can
        ask for. We delete that record after {reportEmailDays} days.
      </p>
      <p>
        Your browser keeps a small cookie (geo_check_leads) for 30 days, only on the check pages. It lets the report page
        show where your report went. It holds the address you typed, signed so it can&apos;t be changed, and only your
        browser sends it.
      </p>
      <p>
        We never sell your email address. We share it only with Resend, which sends our emails for us. We don&apos;t
        upload it to Facebook, Google or any other ad service.
      </p>

      <h2 style={h2}>Free tools</h2>
      <p>
        Our free tools at <a href="/tools">rankwithross.com.au/tools</a> work without an account.
      </p>
      <ul>
        <li>
          Some tools run in your browser: the FAQ Schema Generator, the AI Bot Checker with pasted text, and pasted
          robots.txt, llms.txt or product data. They don&apos;t send what you type to us. If JavaScript is off in your
          browser, the form goes to our server once to build the result, and we don&apos;t keep it.
        </li>
        <li>
          When you enter a web address, our server gets public files from that site (like robots.txt, llms.txt or a
          product page) to check them. We don&apos;t keep the files.
        </li>
        <li>
          The AI Overview Checker sends your search to our data provider, Treg. Treg passes it to a Google results
          service (Crawl4AI, or AnyAPI as a backup). We keep the result in memory for up to 24 hours, so the same search
          is fast next time. If you add your website, we only use it to compare with the results.
        </li>
        <li>
          To stop abuse, we count requests using a scrambled (hashed) copy of your IP address. We hold it in memory and
          clear it within a day. We record what each search cost us, without your IP address or your search.
        </li>
      </ul>
      <p>The AI Visibility Checker is our free product check, described above.</p>

      <h2 style={h2}>Waitlist</h2>
      <p>
        If you join the waitlist on our home page, we keep your name, your email address, the words shown with the form
        and when you joined. We also keep which button you used. If you came from an ad or another website, we keep the
        ad&apos;s tracking tags in the page address (like utm_campaign or Facebook&apos;s click id) and the name of that
        website. To stop abuse, we keep a scrambled (hashed) copy of your IP address for a day.
      </p>
      <p>
        We use this only to contact you about Rank with Ross. We delete it {waitlistMonths} months after you joined, or sooner if
        you ask.
      </p>

      <h2 style={h2}>Booking a call</h2>
      <p>
        Before you pick a time, we ask two questions: do you have a Shopify brand, and how much does your store sell
        each month. If you book a call with Ross on our website, we add it to Ross&apos;s Google Calendar with your name,
        your email address, your store&apos;s website and your answers. We then email you the day and time, with a Google
        Meet link and a calendar file. To give you the time in your own time zone, the page reads your time zone from your
        browser (like Australia/Sydney). We also email Ross the same details, and keep them with the ad&apos;s tracking tags (like
        utm_campaign) if you came from an ad. To stop abuse, we keep a scrambled (hashed) copy of your IP address for a
        day.
      </p>
      <p>
        When you open the booking page, we count the visit, so we can see which of our ads work. We keep the ad&apos;s
        tracking tags, whether the link had Facebook&apos;s click id, and the name of the website that sent you. To count
        each person once a day, we also keep a scrambled (hashed) id made from your IP address and browser, and we
        remove it after {bookVisitorDays} days. We count your answers to the two questions the same way, even if you
        don&apos;t book. We don&apos;t keep your name, email or IP address with the count.
      </p>
      <p>
        We use this only to talk with you about Rank with Ross. We delete a booked call&apos;s details {callMonths} months
        after you booked, or sooner if you ask.
      </p>

      <h2 style={h2} id="maps">
        Free Google Maps check
      </h2>
      <p>
        If you run our free Google Maps check (rankwithross.com.au/visibility), we keep your first name, your phone number,
        the business name you typed, the business you picked on Google Maps, the suburb you typed if your business hides
        its address on Google, the search words used for your map, where
        the business came up in each spot, the words shown under the form and when you ran it. If you came from an ad or another website, we keep
        the ad&apos;s tracking tags in the page address and the name of that website. To stop abuse, we keep a scrambled
        (hashed) copy of your IP address for a day.
      </p>
      <p>
        We email these details to Ross, so he can call or text you about your result. That is what you agree to when
        you press the button. As you type in the business box, we send what you have typed so far to our data supplier,
        who looks it up on Google Maps so we can show you the matching businesses. We pick the search words for your map
        from the business&apos;s public Google details, with help from an AI service (Anthropic), unless you type your own.
        To make your map we send the business, the search words and (if you typed one) your suburb to our data
        suppliers, who search Google Maps for us. We never send any of them your name or phone number. The map picture comes from
        OpenStreetMap, so its servers see your IP address when the picture loads, like any website you visit.
      </p>
      <p>
        Anyone with the link to a map can open it. It shows the business&apos;s public Google details and where it came up,
        never your name or phone number. We delete a check {heatmapMonths} months after you ran it, or sooner if you ask.
      </p>

      <h2 style={h2} id="free-scan">
        Free business check
      </h2>
      <p>
        If you run our free business check (rankwithross.com.au/free-scan), we keep the same details as the free Google
        Maps check above, plus your mobile number, whether you ticked the box for tips and offers by text (and the words
        next to it), your answers to our two questions, and what our checks found: your website&apos;s address and what
        its home page shows, how many reviews nearby businesses have, what ChatGPT, Gemini and Google&apos;s AI said when
        we asked them about your kind of business near you, and your score. We also note when you pressed play on
        Ross&apos;s video, pressed Book a call, and booked.
      </p>
      <p>
        We email these details to Ross, so he can call or text you about your results. That is what you agree to when you
        press the button. Tips and offers by text only come if you ticked that box, and you can reply STOP at any time. To
        check your website we open its home page, like any visitor. To check AI answers we send your kind of business
        and your suburb to our data suppliers, who ask ChatGPT, Gemini and Google for us, and an AI service (Anthropic)
        reads the answers to find the businesses they name. We never send any of them your name or phone number. Ross may
        also keep your first name, mobile, business and results in his customer system (GoHighLevel), so he can keep
        track of who he has called.
      </p>
      <p>
        Your results are never in a link. This browser keeps a random code for your check, so you can see your results
        again on this phone or computer. Nobody can open them without it. This page uses Meta&apos;s pixel like our other
        pages (in Europe and the UK it doesn&apos;t run here). It tells Meta when someone starts a check, picks a
        business, sees a result, presses play or presses Book a call, never your name, phone number, business or score.
        We delete a check {heatmapMonths} months after you ran it, or sooner if you ask.
      </p>

      <h2 style={h2} id="forms">
        Forms in our Facebook and Instagram ads
      </h2>
      <p>
        If you fill in a form in one of our Facebook or Instagram ads, Meta sends us what you gave, like your name, mobile
        number, email address, your business&apos;s name and your answers to the form&apos;s questions. Meta keeps a copy
        too, as Meta&apos;s own privacy policy says.
      </p>
      <p>
        Ross uses it to see if our free trial suits your business and to call or text you about it and about Rank with
        Ross. We delete it {callMonths} months after you sent the form, or sooner if you ask.
      </p>

      <h2 style={h2}>Giveaway</h2>
      <p>
        If you enter our giveaway, we keep your store&apos;s website, your name, email address, what your store sells
        each month, your phone number if you give it, the words shown with the form and when you entered. If you came from an ad or another website, we keep the ad&apos;s
        tracking tags in the page address and the name of that website. To stop abuse, we keep a scrambled (hashed) copy
        of your IP address for a day.
      </p>
      <p>
        We use this to run the draw and to contact you about Rank with Ross. We delete it {giveawayMonths} months after you
        entered, or sooner if you ask.
      </p>

      <h2 style={h2} id="cookies">
        Ads and cookies on our home page, giveaway page and booking page
      </h2>
      <p>
        Our home page, giveaway page and booking page use Meta&apos;s pixel (Meta runs Facebook and Instagram). It lets us
        see which of our ads work and show our ads to people who visited. It tells Meta that a browser looked at the page.
        If you join the waitlist, enter the giveaway or book a call, it tells Meta that someone did. If you tell our
        booking page you have a Shopify brand that sells A$5,000 or more a month, it tells Meta you&apos;re a good fit, but
        not your exact answers. It never sends your name, email address or phone number. Meta may set cookies, and it gets your
        browser&apos;s details and IP address, as Meta&apos;s own privacy policy says.
      </p>
      <p>
        In Europe and the UK, the pixel only starts after you click OK on the cookie notice. Everywhere else, it runs
        unless you click No thanks. To change your choice, clear this site&apos;s cookies and data in your browser, and the
        notice shows again. The pixel is not part of the Rank with Ross app and never sees your store&apos;s data.
      </p>
      <p>
        Our video pages (rankwithross.com.au/for/...) use the same pixel and cookie notice, and it also tells Meta when
        someone presses play on Ross&apos;s video. Ross&apos;s video on them plays from Loom. Nothing loads from Loom until you press play. After that, Loom may set its own cookies, as Loom&apos;s own
        privacy policy says.
      </p>
      <p>
        Our free Google Maps check page uses the same pixel and cookie notice. If you run the check, it tells Meta that
        someone did. It never sends your name or phone number.
      </p>

      <h2 style={h2}>Why we use it</h2>
      <p>
        <b>Your store&apos;s data:</b> only to run Rank with Ross for you. That means checking AI answers about your products,
        writing suggested fixes for you to approve, and showing the clicks, orders and sales that came from AI. We
        don&apos;t use it for ads or anything else.
      </p>
      <p>
        <b>Free product check:</b> to run the check, to email you the report you asked for, and to send tips now and then
        if you ticked the box and confirmed. We don&apos;t use your email address for anything else, and never for ads.
      </p>
      <p>
        <b>Waitlist:</b> only to contact you about Rank with Ross.
      </p>
      <p>
        <b>Booking a call:</b> only to talk with you about Rank with Ross.
      </p>
      <p>
        <b>Giveaway:</b> to run the draw and to contact you about Rank with Ross.
      </p>
      <p>
        <b>Free Google Maps check:</b> to make your map, and so Ross can call or text you about your result and about
        Rank with Ross.
      </p>
      <p>
        <b>Free business check:</b> to run the checks and show you your score, and so Ross can call or text you about
        your results and about Rank with Ross.
      </p>
      <p>
        <b>Forms in our ads:</b> to see if our free trial suits you, and so Ross can call or text you about it.
      </p>

      <h2 style={h2}>Shoppers&apos; choices</h2>
      <p>
        Our web pixel only runs when the shopper says yes to analytics in your store&apos;s cookie banner. (That&apos;s
        Shopify&apos;s customer privacy settings.) If they say no, we record nothing about their visit.
      </p>

      <h2 style={h2}>How long we keep it</h2>
      <ul>
        <li>We remove the scrambled browser id from visit records after {visitIdDays} days.</li>
        <li>We keep everything else while Rank with Ross is installed, so you can compare with your starting point.</li>
        <li>
          When you uninstall, Shopify tells us to delete your store&apos;s data (usually 48 hours later), and we do. As a
          backup, we delete it ourselves {uninstalledDays} days after you uninstall.
        </li>
        <li>If a shopper asks your store to delete their data, we delete any of their orders from our records.</li>
      </ul>

      <h2 style={h2}>How we protect it</h2>
      <p>
        All data is locked (encrypted) while it travels (HTTPS and encrypted database connections) and while it&apos;s
        stored. Each store&apos;s data is kept apart, and only the Rank with Ross app can read it.
      </p>

      <h2 style={h2}>Services we use</h2>
      <ul>
        <li>Railway (Singapore): runs the app.</li>
        <li>Meta (Facebook and Instagram): our own ads, the forms in them, and the pixel on our home page, giveaway page and booking page described above.</li>
        <li>Google: Google Calendar and Google Meet, for calls booked on our website.</li>
        <li>Loom: plays Ross&apos;s video on our video pages, only after you press play.</li>
        <li>Supabase (Tokyo): stores the data.</li>
        <li>
          Treg: gets public AI answers to buying questions, and Google Maps results and AI answers for the free Google Maps
          check and the free business check. It gets the questions, or the business name, suburb and search words, never
          customer data or your name or phone number.
        </li>
        <li>OpenStreetMap: the map picture on the free Google Maps check.</li>
        <li>GoHighLevel: if Ross switches it on, keeps the details of people who run the free business check, so he can keep track of his calls.</li>
        <li>Anthropic (Claude): reads AI answers and writes draft fixes from your product details. It never gets customer data.</li>
        <li>
          Resend: sends your monthly email report and free check reports (and tips, for people who asked for them). It
          gets the email address and the email.
        </li>
      </ul>

      <h2 style={h2}>Your rights and contact</h2>
      <p>
        You can ask us what we hold about your store, or ask us to delete it, at any time
        {contact ? (
          <>
            {" "}
            by emailing <a href={`mailto:${contact}`}>{contact}</a>.
          </>
        ) : (
          <> using the contact details on Rank with Ross&apos;s Shopify App Store listing. Uninstalling Rank with Ross also deletes everything.</>
        )}
      </p>
      <p>
        If you asked for a free check report by email, you can ask us for the email address we hold about you, or ask us
        to delete it. Do it the same way, or reply to any of our emails. If you joined the waitlist, entered the
        giveaway, booked a call, ran the free Google Maps check or filled in a form in our ads, you can ask us for your details or ask us to delete
        them the same way.
      </p>
    </main>
  );
}
