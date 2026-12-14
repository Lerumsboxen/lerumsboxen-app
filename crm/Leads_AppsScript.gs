/**
 * LERUMSBOXEN – LEADS-CRM
 * ============================================================
 * Fristående Apps Script, bundet till ett EGET Google Sheet
 * ("Lerumsboxen Leads"). Håll det skilt från medlemsarket så att
 * leads aldrig kan läsas via appens öppna "pull"-endpoint.
 *
 * Installation (se crm/README.md för detaljer):
 *   1. Skapa ett nytt Google Sheet → Tillägg → Apps Script.
 *   2. Klistra in hela den här filen, spara.
 *   3. Ändra KONFIG nedan (minst NOTIFY_EMAILS).
 *   4. Kör funktionen  setup  en gång (godkänn behörigheter).
 *   5. Driftsätt → Ny driftsättning → Webbapp
 *        Kör som: Jag   ·   Åtkomst: Alla
 *   6. Kopiera webbapp-URL:en till LEADS_SCRIPT_URL i konsultation.html.
 */

// ===================== KONFIG =====================
var KONFIG = {
  GYM_NAME:        'Lerumsboxen',
  NOTIFY_EMAILS:   'calle@lerumsboxen.com,mikael@lerumsboxen.com',  // kommaseparerat, får mejl vid varje nytt lead
  SEND_AUTOREPLY:  true,                   // startvärde för bekräftelsemejlet – slås av/på och redigeras sedan i CRM-appen (✉ Utskick)
  AUTOREPLY_FROM_NAME: 'Lerumsboxen',
  REMINDER_HOUR:   8,                      // daglig påminnelse kl 08
  RETENTION_MONTHS: 12,                    // avslutade leads anonymiseras efter X månader (GDPR)
  MIN_FILL_SECONDS: 5,                     // spamskydd: formulär ifyllt snabbare än så = bot

  // --- Meta Conversions API (skickar varje lead direkt till Meta) ---
  // Token sparas INTE här utan i Projektinställningar → Skriptegenskaper som META_CAPI_TOKEN.
  META_PIXEL_ID:   '1663730088550791',
  META_CAPI_SEND_CONTACT: false,           // true = skicka även hashad e-post/telefon (kräver att samtyckestexten nämner Meta)

  // --- CRM-appen ---
  CRM_APP_URL:     'https://app.lerumsboxen.com/crm/', // CRM-appens adress (används i mejlen)
  // Vem får logga in i CRM-appen? Admins i medlemsregistret (kolumn "admin" = admin och kopplat Google-konto i "email"),
  // plus de Google-konton som står här (kommaseparerat), t.ex. som reserv om registret inte går att läsa.
  MEMBERS_SPREADSHEET_ID: '',            // ID för medlemsappens kalkylark (delen mellan /d/ och /edit i adressen)
  MEMBERS_SHEET:   'Members',
  CRM_USERS:       'centerlund@gmail.com,mickestrand80@gmail.com',
  // OAuth-klient för "Logga in med Google" (samma som medlemsappen). Måste ha https://app.lerumsboxen.com som godkänt ursprung.
  GOOGLE_CLIENT_ID: '731937673278-t86r292b49833pq4l5npptfo9bcfaipk.apps.googleusercontent.com',
  NO_ANSWER_DAYS:  3,                      // mejla SMS-förslag när leadet inte svarat på X dagar
  SMS_TEMPLATE:    'Hej {förnamn}! Det är {gym}. Vi har försökt ringa dig angående din förfrågan om en kostnadsfri konsultation. ' +
                   'Svara gärna här när det passar att vi ringer, eller ring oss tillbaka. Ha en fin dag!'
};

// Standardtext för bekräftelsemejlet. Själva texten redigeras i CRM-appen och sparas i Script Properties;
// det här används bara tills någon sparat en egen text, och när man trycker "Återställ standard".
// Platshållare: {förnamn} {namn} {gym} {intresse}
var AUTOREPLY_DEFAULT = {
  subject: 'Tack! Vi hör av oss – {gym}',
  body: [
    'Hej {förnamn}!',
    '',
    'Tack för att du hört av dig till {gym}. Vi har tagit emot din förfrågan om en konsultation och återkommer till dig så snart vi kan, oftast inom ett dygn.',
    '',
    'Vill du nå oss innan dess? Svara bara på det här mejlet.',
    '',
    'Hälsningar,',
    '{gym}'
  ].join('\n')
};

var SHEET_LEADS    = 'Leads';
var SHEET_OVERVIEW = 'Översikt';

var COLS = [
  'ID', 'Inkommen', 'Namn', 'Telefon', 'E-post', 'Intresse', 'Bäst att nå',
  'Meddelande', 'Källa', 'Status', 'Ansvarig', 'Senast kontaktad',
  'Nästa uppföljning', 'Anteckningar', 'Samtalsförsök', 'Ej nådd sedan', 'SMS skickat', 'Erfarenhet FF'
];

var STATUSES = [
  'Ny',
  'Kontaktad',
  'Konsultation bokad',
  'Konsultation genomförd',
  'Blev medlem',
  'Ej intresserad',
  'Ingen kontakt'
];
var CLOSED_STATUSES = ['Blev medlem', 'Ej intresserad', 'Ingen kontakt'];

var STATUS_COLORS = {
  'Ny':                     '#fde2e4',
  'Kontaktad':              '#fff1c2',
  'Konsultation bokad':     '#dbeafe',
  'Konsultation genomförd': '#e0e7ff',
  'Blev medlem':            '#d1fae5',
  'Ej intresserad':         '#eeeeee',
  'Ingen kontakt':          '#eeeeee'
};

function col_(name) { return COLS.indexOf(name) + 1; }

// ===================== WEBBAPP =====================

/** CRM-appen ligger på app.lerumsboxen.com/crm/ – GET här är bara en hälsokontroll. */
function doGet() {
  return json_({ ok: true, service: 'leads', app: KONFIG.CRM_APP_URL });
}

function doPost(e) {
  try {
    var d = parseBody_(e);

    // --- Anrop från CRM-appen (kräver Google-inloggning + konto i CRM_USERS) ---
    if (d.action === 'api') return handleApi_(d);

    // --- Spamskydd ---
    if (d.website) return json_({ ok: true });                         // honeypot ifylld → låtsas ok
    var started = Number(d.startedAt || 0);
    if (started && (Date.now() - started) / 1000 < KONFIG.MIN_FILL_SECONDS) {
      return json_({ ok: true });
    }

    // --- Validering ---
    var lead = {
      namn:      clean_(d.name, 100),
      telefon:   clean_(d.phone, 40),
      epost:     clean_(d.email, 120).toLowerCase(),
      intresse:  clean_(d.interest, 80),
      tid:       clean_(d.contactTime, 60),
      erfarenhet:clean_(d.experience, 10),
      meddelande:clean_(d.message, 2000),
      kalla:     clean_(d.source, 200)
    };
    if (!lead.namn) return json_({ ok: false, error: 'Namn saknas' });
    if (!lead.telefon && !lead.epost) return json_({ ok: false, error: 'Ange telefon eller e-post' });
    if (lead.epost && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(lead.epost)) {
      return json_({ ok: false, error: 'Ogiltig e-postadress' });
    }
    if (d.consent !== true && d.consent !== 'true' && d.consent !== 'on') {
      return json_({ ok: false, error: 'Samtycke krävs' });
    }

    // --- Dubblettskydd: samma kontakt inom 10 min ---
    var cache = CacheService.getScriptCache();
    var key = 'lead_' + Utilities.base64EncodeWebSafe(lead.epost + '|' + lead.telefon).slice(0, 200);
    if (cache.get(key)) return json_({ ok: true, duplicate: true });
    cache.put(key, '1', 600);

    // --- Spara ---
    var lock = LockService.getScriptLock();
    lock.waitLock(10000);
    var id;
    try {
      var sh = getLeadsSheet_();
      id = nextId_(sh);
      var row = COLS.map(function () { return ''; });
      row[col_('ID') - 1]                = id;
      row[col_('Inkommen') - 1]          = new Date();
      row[col_('Namn') - 1]              = safe_(lead.namn);
      row[col_('Telefon') - 1]           = safe_(lead.telefon);
      row[col_('E-post') - 1]            = safe_(lead.epost);
      row[col_('Intresse') - 1]          = safe_(lead.intresse);
      row[col_('Bäst att nå') - 1]       = safe_(lead.tid);
      row[col_('Meddelande') - 1]        = safe_(lead.meddelande);
      row[col_('Källa') - 1]             = safe_(lead.kalla);
      row[col_('Erfarenhet FF') - 1]     = safe_(lead.erfarenhet);
      row[col_('Status') - 1]            = 'Ny';
      row[col_('Ansvarig') - 1]          = '';
      row[col_('Senast kontaktad') - 1]  = '';
      row[col_('Nästa uppföljning') - 1] = '';
      row[col_('Anteckningar') - 1]      = '';
      sh.appendRow(row);
    } finally {
      lock.releaseLock();
    }

    // --- Mejl (fel här ska inte fälla anmälan) ---
    try { notifyStaff_(id, lead); } catch (err) { console.error('notifyStaff', err); }
    try { sendMetaLead_(id, lead, d); } catch (err) { console.error('metaCapi', err); }
    if (lead.epost && getAutoReply_().enabled) {
      try { autoReply_(lead); } catch (err) { console.error('autoReply', err); }
    }

    return json_({ ok: true, id: id });
  } catch (err) {
    console.error(err);
    return json_({ ok: false, error: 'Serverfel – försök igen eller ring oss.' });
  }
}

function parseBody_(e) {
  if (e && e.postData && e.postData.contents) {
    try { return JSON.parse(e.postData.contents); } catch (_) { /* föll igenom till form-data */ }
  }
  return (e && e.parameter) || {};
}

// ===================== MEJL =====================

function notifyStaff_(id, lead) {
  var url = SpreadsheetApp.getActiveSpreadsheet().getUrl();
  var subject = 'Nytt lead #' + id + ': ' + lead.namn + (lead.intresse ? ' – ' + lead.intresse : '');
  var lines = [
    'Ny konsultationsförfrågan via hemsidan.',
    '',
    'Namn:        ' + lead.namn,
    'Telefon:     ' + (lead.telefon || '–'),
    'E-post:      ' + (lead.epost || '–'),
    'Intresse:    ' + (lead.intresse || '–'),
    'Tränat FF/CrossFit tidigare: ' + (lead.erfarenhet || '–'),
    'Bäst att nå: ' + (lead.tid || '–'),
    'Källa:       ' + (lead.kalla || '–'),
    '',
    'Meddelande:',
    lead.meddelande || '–',
    '',
    'Öppna CRM: ' + (KONFIG.CRM_APP_URL || url)
  ];
  var opts = { name: KONFIG.GYM_NAME + ' CRM' };
  if (lead.epost) opts.replyTo = lead.epost;
  MailApp.sendEmail(KONFIG.NOTIFY_EMAILS, subject, lines.join('\n'), opts);
}

function autoReply_(lead, to, subjectPrefix) {
  var t = getAutoReply_();
  MailApp.sendEmail(to || lead.epost, (subjectPrefix || '') + fillTemplate_(t.subject, lead), fillTemplate_(t.body, lead), {
    name: KONFIG.AUTOREPLY_FROM_NAME,
    replyTo: KONFIG.NOTIFY_EMAILS.split(',')[0].trim()
  });
}

/** Läser bekräftelsemejlets inställningar (redigeras i CRM-appen). */
function getAutoReply_() {
  var p = PropertiesService.getScriptProperties().getProperties();
  return {
    enabled: p.autoreply_enabled === undefined ? KONFIG.SEND_AUTOREPLY : p.autoreply_enabled === 'true',
    subject: p.autoreply_subject || AUTOREPLY_DEFAULT.subject,
    body:    p.autoreply_body    || AUTOREPLY_DEFAULT.body,
    updated: p.autoreply_updated || ''
  };
}

function fillTemplate_(tpl, lead) {
  var namn = String(lead.namn || '').trim();
  return String(tpl || '')
    .replace(/\{förnamn\}/g, namn.split(/\s+/)[0] || '')
    .replace(/\{namn\}/g, namn)
    .replace(/\{gym\}/g, KONFIG.GYM_NAME)
    .replace(/\{intresse\}/g, lead.intresse || 'träning');
}

// ===================== PÅMINNELSER =====================

/** Körs dagligen: mejlar leads som väntat >24h eller har uppföljning idag/försenad. */
function dailyReminder() {
  try { checkNoAnswer_(); } catch (err) { console.error('checkNoAnswer', err); }
  var sh = getLeadsSheet_();
  var data = sh.getDataRange().getValues();
  if (data.length < 2) return;

  var now = new Date();
  var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  var uncontacted = [], followUps = [];

  for (var i = 1; i < data.length; i++) {
    var r = data[i];
    var status = r[col_('Status') - 1];
    if (CLOSED_STATUSES.indexOf(status) >= 0) continue;
    var label = '#' + r[col_('ID') - 1] + ' ' + r[col_('Namn') - 1] + ' – ' +
                (r[col_('Telefon') - 1] || r[col_('E-post') - 1]) + ' (' + status + ')';

    var inkommen = r[col_('Inkommen') - 1];
    if (status === 'Ny' && inkommen instanceof Date && now - inkommen > 24 * 3600 * 1000) {
      var days = Math.floor((now - inkommen) / (24 * 3600 * 1000));
      uncontacted.push(label + ', väntat ' + days + ' dag' + (days === 1 ? '' : 'ar'));
    }
    var next = r[col_('Nästa uppföljning') - 1];
    if (next instanceof Date && next <= today) {
      followUps.push(label + ', uppföljning ' + Utilities.formatDate(next, Session.getScriptTimeZone(), 'yyyy-MM-dd'));
    }
  }

  if (!uncontacted.length && !followUps.length) return;

  var body = [];
  if (uncontacted.length) body.push('EJ KONTAKTADE (>24 h):', uncontacted.join('\n'), '');
  if (followUps.length)  body.push('UPPFÖLJNING IDAG / FÖRSENAD:', followUps.join('\n'), '');
  body.push('Öppna CRM: ' + (KONFIG.CRM_APP_URL || SpreadsheetApp.getActiveSpreadsheet().getUrl()));

  MailApp.sendEmail(
    KONFIG.NOTIFY_EMAILS,
    KONFIG.GYM_NAME + ' leads: ' + (uncontacted.length + followUps.length) + ' att ta hand om',
    body.join('\n'),
    { name: KONFIG.GYM_NAME + ' CRM' }
  );
}

/** GDPR: anonymiserar avslutade leads äldre än RETENTION_MONTHS. Statistiken (status, intresse, källa, datum) behålls. */
function anonymizeOldLeads() {
  var sh = getLeadsSheet_();
  var data = sh.getDataRange().getValues();
  var cutoff = new Date();
  cutoff.setMonth(cutoff.getMonth() - KONFIG.RETENTION_MONTHS);
  var piiCols = ['Namn', 'Telefon', 'E-post', 'Meddelande', 'Anteckningar'];
  var count = 0;

  for (var i = 1; i < data.length; i++) {
    var r = data[i];
    var status = r[col_('Status') - 1];
    if (status === 'Blev medlem') continue; // medlemmar finns i medlemsregistret; rensa manuellt vid behov
    if (CLOSED_STATUSES.indexOf(status) < 0) continue;
    var inkommen = r[col_('Inkommen') - 1];
    if (!(inkommen instanceof Date) || inkommen > cutoff) continue;
    if (r[col_('Namn') - 1] === '(anonymiserad)') continue;
    piiCols.forEach(function (c) {
      sh.getRange(i + 1, col_(c)).setValue(c === 'Namn' ? '(anonymiserad)' : '');
    });
    count++;
  }
  console.log('Anonymiserade ' + count + ' leads');
}

// ===================== INGET SVAR → SMS-FÖRSLAG =====================

/** Mejlar ett färdigt SMS för varje lead som inte svarat på NO_ANSWER_DAYS dagar. Körs av dailyReminder. */
function checkNoAnswer_() {
  var sh = getLeadsSheet_();
  var data = sh.getDataRange().getValues();
  var props = PropertiesService.getScriptProperties();
  var limit = KONFIG.NO_ANSWER_DAYS * 24 * 3600 * 1000;
  var now = new Date();

  for (var i = 1; i < data.length; i++) {
    var lead = rowToLead_(data[i]);
    if (!lead.id || CLOSED_STATUSES.indexOf(lead.status) >= 0) continue;
    if (!lead.ejNaddSedan || lead.smsSkickat || !lead.telefon) continue;
    if (now - new Date(lead.ejNaddSedan) < limit) continue;
    var key = 'smsmail_' + lead.id + '_' + lead.ejNaddSedan.slice(0, 10);
    if (props.getProperty(key)) continue;

    var sms = smsText_(lead);
    var smsLink = 'sms:' + lead.telefon.replace(/[^\d+]/g, '') + '?&body=' + encodeURIComponent(sms);
    var appUrl = KONFIG.CRM_APP_URL || SpreadsheetApp.getActiveSpreadsheet().getUrl();
    var html =
      '<p><b>' + esc_(lead.namn) + '</b> har inte svarat i telefon på ' + KONFIG.NO_ANSWER_DAYS +
      ' dagar (' + lead.forsok + ' försök). Skicka gärna ett SMS:</p>' +
      '<p>Telefon: <a href="tel:' + esc_(lead.telefon) + '">' + esc_(lead.telefon) + '</a></p>' +
      '<div style="background:#f4f4f5;border-left:3px solid #e8001d;padding:12px 14px;font-size:15px;line-height:1.5">' +
      esc_(sms) + '</div>' +
      '<p><a href="' + smsLink + '" style="display:inline-block;background:#e8001d;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none">Öppna i SMS (mobil)</a></p>' +
      '<p style="color:#666;font-size:13px">Markera SMS:et som skickat i <a href="' + appUrl + '">CRM-appen</a> när du skickat det.</p>';
    var text = lead.namn + ' har inte svarat på ' + KONFIG.NO_ANSWER_DAYS + ' dagar.\nTelefon: ' + lead.telefon +
      '\n\nSMS att kopiera:\n' + sms + '\n\nCRM: ' + appUrl;

    MailApp.sendEmail(KONFIG.NOTIFY_EMAILS, 'Inget svar: skicka SMS till ' + lead.namn, text, {
      htmlBody: html, name: KONFIG.GYM_NAME + ' CRM'
    });
    props.setProperty(key, new Date().toISOString());
  }
}

function smsText_(lead) {
  var first = String(lead.namn || '').split(' ')[0];
  return KONFIG.SMS_TEMPLATE.replace(/\{förnamn\}/g, first).replace(/\{gym\}/g, KONFIG.GYM_NAME);
}

function esc_(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

// ===================== INLOGGNING OCH API FÖR CRM-APPEN =====================

var CURRENT_USER_ = null; // sätts av handleApi_ efter verifierad Google-inloggning

/** Funktioner som CRM-appen får anropa. Inget annat i scriptet går att nå via API:t. */
var API_FUNCTIONS_ = {
  getBoard:              function (a) { return getBoard(); },
  updateLead:            function (a) { return updateLead(a[0], a[1]); },
  logCall:               function (a) { return logCall(a[0], a[1]); },
  markSmsSent:           function (a) { return markSmsSent(a[0], a[1]); },
  addLeadFromApp:        function (a) { return addLeadFromApp(a[0]); },
  getAutoReplySettings:  function (a) { return getAutoReplySettings(); },
  saveAutoReplySettings: function (a) { return saveAutoReplySettings(a[0]); },
  sendAutoReplyTest:     function (a) { return sendAutoReplyTest(a[0]); }
};

function AuthError_(msg) { var e = new Error(msg); e.auth = true; return e; }

function allowedUsers_() {
  return KONFIG.CRM_USERS.split(',').map(function (s) { return s.trim().toLowerCase(); }).filter(String);
}

function handleApi_(d) {
  try {
    CURRENT_USER_ = verifyIdToken_(d.idToken);
    var fn = API_FUNCTIONS_.hasOwnProperty(d.fn) ? API_FUNCTIONS_[d.fn] : null;
    if (!fn) return json_({ ok: false, error: 'Okänd funktion' });
    return json_({ ok: true, result: fn(Array.isArray(d.args) ? d.args : []) });
  } catch (err) {
    if (!err.auth) console.error(err);
    return json_({ ok: false, auth: !!err.auth, error: err.message || 'Serverfel' });
  } finally {
    CURRENT_USER_ = null;
  }
}

/**
 * Verifierar Googles ID-token (från "Logga in med Google") och returnerar e-postadressen.
 * Kräver: giltig token enligt Google, rätt OAuth-klient, verifierad e-post, ej utgången,
 * och att adressen står i CRM_USERS.
 */
function verifyIdToken_(token) {
  if (!token || typeof token !== 'string' || token.length > 4096) throw AuthError_('Inte inloggad');
  var cache = CacheService.getScriptCache();
  var key = 'tok_' + Utilities.base64EncodeWebSafe(
    Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, token));
  var email = cache.get(key);

  if (!email) {
    var res = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(token),
      { muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) throw AuthError_('Inloggningen har gått ut – logga in igen');
    var info = JSON.parse(res.getContentText());
    var exp = Number(info.exp) * 1000;
    if (info.aud !== KONFIG.GOOGLE_CLIENT_ID) throw AuthError_('Fel inloggningsklient');
    if (info.iss !== 'accounts.google.com' && info.iss !== 'https://accounts.google.com') throw AuthError_('Ogiltig inloggning');
    if (String(info.email_verified) !== 'true') throw AuthError_('E-postadressen är inte verifierad hos Google');
    if (!(exp > Date.now())) throw AuthError_('Inloggningen har gått ut – logga in igen');
    email = String(info.email || '').toLowerCase();
    var ttl = Math.min(300, Math.floor((exp - Date.now()) / 1000));
    if (ttl > 5) cache.put(key, email, ttl);
  }

  if (!isCrmAllowed_(email)) throw AuthError_('Kontot ' + email + ' har inte admin-behörighet till CRM:et');
  return email;
}

/** Sant om e-postadressen står i CRM_USERS eller tillhör en admin i medlemsregistret. */
function isCrmAllowed_(email) {
  if (allowedUsers_().indexOf(email) >= 0) return true;
  return memberAdmins_().indexOf(email) >= 0;
}

/** E-postadresser till admins i medlemsregistret. Cachas i 5 minuter. */
function memberAdmins_() {
  if (!KONFIG.MEMBERS_SPREADSHEET_ID) return [];
  var cache = CacheService.getScriptCache();
  var hit = cache.get('member_admins');
  if (hit !== null) return JSON.parse(hit);
  var admins = [];
  try {
    var sh = SpreadsheetApp.openById(KONFIG.MEMBERS_SPREADSHEET_ID).getSheetByName(KONFIG.MEMBERS_SHEET);
    var vals = sh ? sh.getDataRange().getValues() : [];
    if (vals.length > 1) {
      var head = vals[0].map(function (h) { return String(h).toLowerCase().trim(); });
      var cAdmin = head.indexOf('admin'), cEmail = head.indexOf('email');
      if (cAdmin >= 0 && cEmail >= 0) {
        for (var i = 1; i < vals.length; i++) {
          var isAdm = String(vals[i][cAdmin]).toLowerCase().trim() === 'admin';
          var em = String(vals[i][cEmail] || '').toLowerCase().trim();
          if (isAdm && em) admins.push(em);
        }
      }
    }
  } catch (err) {
    console.error('memberAdmins', err);
    return []; // cacha inte fel – försök igen nästa anrop
  }
  cache.put('member_admins', JSON.stringify(admins), 300);
  return admins;
}

/** Kör i editorn för att se vilka som får logga in just nu. */
function visaCrmBehoriga() {
  CacheService.getScriptCache().remove('member_admins');
  console.log('CRM_USERS: ' + (allowedUsers_().join(', ') || '(tom)'));
  console.log('Admins i medlemsregistret: ' + (memberAdmins_().join(', ') || '(inga / registret ej kopplat)'));
}

/** Inloggad användare. Allt i CRM:et går via handleApi_, så utan verifierad inloggning nekas anropet. */
function requireUser_() {
  if (CURRENT_USER_) return CURRENT_USER_;
  throw AuthError_('Inte inloggad');
}

function iso_(v) { return v instanceof Date ? v.toISOString() : ''; }
function day_(v) {
  return v instanceof Date ? Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd') : '';
}

function rowToLead_(r) {
  function g(c) { return r[col_(c) - 1]; }
  return {
    id:               Number(g('ID')) || 0,
    inkommen:         iso_(g('Inkommen')),
    namn:             String(g('Namn') || ''),
    telefon:          String(g('Telefon') || ''),
    epost:            String(g('E-post') || ''),
    intresse:         String(g('Intresse') || ''),
    tid:              String(g('Bäst att nå') || ''),
    meddelande:       String(g('Meddelande') || ''),
    kalla:            String(g('Källa') || ''),
    status:           String(g('Status') || 'Ny'),
    ansvarig:         String(g('Ansvarig') || ''),
    senastKontaktad:  iso_(g('Senast kontaktad')),
    nastaUppfoljning: day_(g('Nästa uppföljning')),
    anteckningar:     String(g('Anteckningar') || ''),
    forsok:           Number(g('Samtalsförsök')) || 0,
    ejNaddSedan:      iso_(g('Ej nådd sedan')),
    smsSkickat:       iso_(g('SMS skickat')),
    erfarenhet:       String(g('Erfarenhet FF') || '')
  };
}

function findRow_(sh, id) {
  var last = sh.getLastRow();
  if (last < 2) return -1;
  var ids = sh.getRange(2, col_('ID'), last - 1, 1).getValues();
  for (var i = 0; i < ids.length; i++) if (Number(ids[i][0]) === Number(id)) return i + 2;
  return -1;
}

/** Läser raden, låter fn ändra lead-objektet via set(kolumn, värde), och returnerar uppdaterat lead. */
function withLead_(id, fn) {
  requireUser_();
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var sh = getLeadsSheet_();
    var row = findRow_(sh, id);
    if (row < 0) throw new Error('Leadet finns inte längre');
    var range = sh.getRange(row, 1, 1, COLS.length);
    var vals = range.getValues()[0];
    var set = function (c, v) { vals[col_(c) - 1] = v; };
    fn(rowToLead_(vals), set);
    // Skriv tillbaka text skyddad mot formelinjektion (getValues tappar apostrof-prefixet)
    range.setValues([vals.map(function (v) { return typeof v === 'string' ? safe_(v) : v; })]);
    return rowToLead_(vals);
  } finally {
    lock.releaseLock();
  }
}

function getBoard() {
  var me = requireUser_();
  var sh = getLeadsSheet_();
  var data = sh.getDataRange().getValues();
  var leads = [];
  for (var i = 1; i < data.length; i++) {
    var l = rowToLead_(data[i]);
    if (l.id) leads.push(l);
  }
  return {
    me: me,
    gym: KONFIG.GYM_NAME,
    statuses: STATUSES,
    closed: CLOSED_STATUSES,
    noAnswerDays: KONFIG.NO_ANSWER_DAYS,
    smsTemplate: KONFIG.SMS_TEMPLATE.replace(/\{gym\}/g, KONFIG.GYM_NAME),
    sheetUrl: SpreadsheetApp.getActiveSpreadsheet().getUrl(),
    leads: leads
  };
}

var REACHED_STATUSES = ['Konsultation bokad', 'Konsultation genomförd', 'Blev medlem'];

function updateLead(id, changes) {
  return withLead_(id, function (lead, set) {
    changes = changes || {};
    if (changes.status !== undefined) {
      if (STATUSES.indexOf(changes.status) < 0) throw new Error('Okänd status');
      set('Status', changes.status);
      if (changes.status !== 'Ny' && !lead.senastKontaktad) set('Senast kontaktad', new Date());
      if (REACHED_STATUSES.indexOf(changes.status) >= 0) set('Ej nådd sedan', '');
    }
    var text = { namn: 'Namn', telefon: 'Telefon', epost: 'E-post', intresse: 'Intresse', erfarenhet: 'Erfarenhet FF',
                 ansvarig: 'Ansvarig', anteckningar: 'Anteckningar' };
    Object.keys(text).forEach(function (k) {
      if (changes[k] !== undefined) set(text[k], safe_(clean_(changes[k], k === 'anteckningar' ? 5000 : 200)));
    });
    if (changes.nastaUppfoljning !== undefined) {
      var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(changes.nastaUppfoljning || '');
      set('Nästa uppföljning', m ? new Date(+m[1], +m[2] - 1, +m[3]) : '');
    }
  });
}

/** Loggar ett samtal. answered=false startar 3-dagarsklockan för SMS-förslaget. */
function logCall(id, answered) {
  return withLead_(id, function (lead, set) {
    var now = new Date();
    set('Samtalsförsök', lead.forsok + 1);
    set('Senast kontaktad', now);
    if (answered) {
      set('Ej nådd sedan', '');
      if (lead.status === 'Ny') set('Status', 'Kontaktad');
    } else if (!lead.ejNaddSedan) {
      set('Ej nådd sedan', now);
    }
  });
}

function markSmsSent(id, sent) {
  return withLead_(id, function (lead, set) {
    set('SMS skickat', sent === false ? '' : new Date());
  });
}

function addLeadFromApp(d) {
  requireUser_();
  d = d || {};
  var namn = clean_(d.namn, 100);
  if (!namn) throw new Error('Namn saknas');
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var sh = getLeadsSheet_();
    var row = COLS.map(function () { return ''; });
    row[col_('ID') - 1] = nextId_(sh);
    row[col_('Inkommen') - 1] = new Date();
    row[col_('Namn') - 1] = safe_(namn);
    row[col_('Telefon') - 1] = safe_(clean_(d.telefon, 40));
    row[col_('E-post') - 1] = safe_(clean_(d.epost, 120).toLowerCase());
    row[col_('Intresse') - 1] = safe_(clean_(d.intresse, 80));
    row[col_('Meddelande') - 1] = safe_(clean_(d.meddelande, 2000));
    row[col_('Källa') - 1] = safe_(clean_(d.kalla, 80) || 'Manuellt');
    row[col_('Erfarenhet FF') - 1] = safe_(clean_(d.erfarenhet, 10));
    row[col_('Status') - 1] = 'Ny';
    sh.appendRow(row);
    return rowToLead_(row);
  } finally {
    lock.releaseLock();
  }
}

// ----- Bekräftelsemejl (✉ Utskick i appen) -----

function getAutoReplySettings() {
  requireUser_();
  var t = getAutoReply_();
  t.defaults = AUTOREPLY_DEFAULT;
  t.gym = KONFIG.GYM_NAME;
  t.replyTo = KONFIG.NOTIFY_EMAILS.split(',')[0].trim();
  return t;
}

function validAutoReply_(s) {
  s = s || {};
  var subject = clean_(s.subject, 200);
  var body = String(s.body == null ? '' : s.body).replace(/\r\n/g, '\n').slice(0, 5000).trim();
  if (!subject) throw new Error('Ämnesraden får inte vara tom');
  if (!body) throw new Error('Texten får inte vara tom');
  return { enabled: s.enabled !== false, subject: subject, body: body };
}

function saveAutoReplySettings(s) {
  var me = requireUser_();
  var v = validAutoReply_(s);
  var stamp = me + ' ' + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm');
  PropertiesService.getScriptProperties().setProperties({
    autoreply_enabled: String(v.enabled),
    autoreply_subject: v.subject,
    autoreply_body:    v.body,
    autoreply_updated: stamp
  });
  return getAutoReplySettings();
}

/** Skickar texten som står i rutan (även osparad) till den inloggade, med ett påhittat lead. */
function sendAutoReplyTest(s) {
  var me = requireUser_();
  var v = validAutoReply_(s);
  var lead = { namn: 'Anna Svensson', intresse: 'Funktionell fitness / CrossFit' };
  MailApp.sendEmail(me, '[TEST] ' + fillTemplate_(v.subject, lead), fillTemplate_(v.body, lead), {
    name: KONFIG.AUTOREPLY_FROM_NAME,
    replyTo: KONFIG.NOTIFY_EMAILS.split(',')[0].trim()
  });
  return me;
}

// ===================== AUTOMATIK I ARKET =====================

/** Enkel trigger: när status ändras från "Ny" sätts "Senast kontaktad" till idag om den är tom. */
function onEdit(e) {
  if (!e || !e.range) return;
  var sh = e.range.getSheet();
  if (sh.getName() !== SHEET_LEADS) return;
  if (e.range.getColumn() !== col_('Status') || e.range.getRow() < 2) return;
  var val = e.range.getValue();
  if (!val || val === 'Ny') return;
  var lastCell = sh.getRange(e.range.getRow(), col_('Senast kontaktad'));
  if (!lastCell.getValue()) lastCell.setValue(new Date());
}

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Leads')
    .addItem('Skicka påminnelse nu', 'dailyReminder')
    .addItem('Lägg till lead manuellt…', 'addLeadManually')
    .addSeparator()
    .addItem('Kör setup igen (formatering)', 'setup')
    .addItem('Installera dagliga triggers', 'installTriggers')
    .addToUi();
}

/** För leads som ringer eller kommer in direkt – lägger en tom rad med ID och datum. */
function addLeadManually() {
  var sh = getLeadsSheet_();
  var id = nextId_(sh);
  var row = COLS.map(function () { return ''; });
  row[col_('ID') - 1] = id;
  row[col_('Inkommen') - 1] = new Date();
  row[col_('Källa') - 1] = 'Manuellt';
  row[col_('Status') - 1] = 'Ny';
  sh.appendRow(row);
  sh.setActiveRange(sh.getRange(sh.getLastRow(), col_('Namn')));
}

// ===================== SETUP =====================

/** Kör en gång. Skapar flikar, rubriker, rullistor, färger och översikt. Säker att köra igen. */
function setup() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(SHEET_LEADS) || ss.insertSheet(SHEET_LEADS, 0);

  // Rubriker
  sh.getRange(1, 1, 1, COLS.length).setValues([COLS])
    .setFontWeight('bold').setBackground('#0b0b0d').setFontColor('#ffffff');
  sh.setFrozenRows(1);
  sh.setFrozenColumns(3);

  var maxRows = Math.max(sh.getMaxRows(), 1000);
  if (sh.getMaxRows() < maxRows) sh.insertRowsAfter(sh.getMaxRows(), maxRows - sh.getMaxRows());
  var n = maxRows - 1;

  // Format
  sh.getRange(2, col_('Inkommen'), n, 1).setNumberFormat('yyyy-mm-dd hh:mm');
  sh.getRange(2, col_('Senast kontaktad'), n, 1).setNumberFormat('yyyy-mm-dd');
  sh.getRange(2, col_('Nästa uppföljning'), n, 1).setNumberFormat('yyyy-mm-dd');
  sh.getRange(2, col_('Ej nådd sedan'), n, 1).setNumberFormat('yyyy-mm-dd hh:mm');
  sh.getRange(2, col_('SMS skickat'), n, 1).setNumberFormat('yyyy-mm-dd hh:mm');
  sh.getRange(2, col_('Samtalsförsök'), n, 1).setNumberFormat('0');
  sh.getRange(2, col_('Telefon'), n, 1).setNumberFormat('@');
  sh.getRange(2, col_('Meddelande'), n, 1).setWrap(true);
  sh.getRange(2, col_('Anteckningar'), n, 1).setWrap(true);

  // Rullistor
  var statusRule = SpreadsheetApp.newDataValidation()
    .requireValueInList(STATUSES, true).setAllowInvalid(false).build();
  sh.getRange(2, col_('Status'), n, 1).setDataValidation(statusRule);

  var dateRule = SpreadsheetApp.newDataValidation()
    .requireDate().setAllowInvalid(false).build();
  sh.getRange(2, col_('Senast kontaktad'), n, 1).setDataValidation(dateRule);
  sh.getRange(2, col_('Nästa uppföljning'), n, 1).setDataValidation(dateRule);

  // Färg per status (hela raden)
  var statusLetter = columnLetter_(col_('Status'));
  var full = sh.getRange(2, 1, n, COLS.length);
  var rules = STATUSES.map(function (s) {
    return SpreadsheetApp.newConditionalFormatRule()
      .whenFormulaSatisfied('=$' + statusLetter + '2="' + s + '"')
      .setBackground(STATUS_COLORS[s]).setRanges([full]).build();
  });
  // Försenad uppföljning → röd text
  var nextLetter = columnLetter_(col_('Nästa uppföljning'));
  rules.push(SpreadsheetApp.newConditionalFormatRule()
    .whenFormulaSatisfied('=AND($' + nextLetter + '2<>"",$' + nextLetter + '2<=TODAY(),ISNA(MATCH($' +
      statusLetter + '2,{"Blev medlem";"Ej intresserad";"Ingen kontakt"},0)))')
    .setFontColor('#b0001a').setBold(true)
    .setRanges([sh.getRange(2, col_('Nästa uppföljning'), n, 1)]).build());
  sh.setConditionalFormatRules(rules);

  // Kolumnbredder
  var widths = { 'ID': 50, 'Inkommen': 130, 'Namn': 170, 'Telefon': 120, 'E-post': 200,
    'Intresse': 170, 'Bäst att nå': 110, 'Meddelande': 280, 'Källa': 140, 'Status': 170,
    'Ansvarig': 100, 'Senast kontaktad': 120, 'Nästa uppföljning': 130, 'Anteckningar': 300,
    'Samtalsförsök': 100, 'Ej nådd sedan': 130, 'SMS skickat': 130, 'Erfarenhet FF': 110 };
  Object.keys(widths).forEach(function (k) { sh.setColumnWidth(col_(k), widths[k]); });

  var filter = sh.getFilter();
  if (filter && filter.getRange().getNumColumns() < COLS.length) { filter.remove(); filter = null; }
  if (!filter) sh.getRange(1, 1, maxRows, COLS.length).createFilter();

  buildOverview_(ss);

  // Ta bort tomt standardblad
  var blank = ss.getSheetByName('Blad1') || ss.getSheetByName('Sheet1');
  if (blank && blank.getLastRow() === 0 && ss.getSheets().length > 1) ss.deleteSheet(blank);

  ss.setActiveSheet(sh);
}

/** Kör denna om fliken Översikt visar #ERROR!. Bygger bara om Översikt – fliken Leads rörs inte. */
function lagaOversikt() {
  buildOverview_(SpreadsheetApp.getActiveSpreadsheet());
}

/**
 * Sheets med svenska inställningar vill ha semikolon mellan argument, engelska vill ha komma.
 * Testar vad arket accepterar och returnerar rätt tecken.
 */
function argSep_(sheet) {
  // Språk med decimalkomma (sv, de, fr …) kräver semikolon. Engelska, asiatiska m.fl. använder komma.
  var loc = String(sheet.getParent().getSpreadsheetLocale() || 'en_US');
  return /^(en|ja|zh|ko|th|he|hi|ms|fil|tl)(_|$)/.test(loc) ? ',' : ';';
}

/** Byter argument-komman mot sep. Komman inuti "citattecken" (t.ex. QUERY-texten) lämnas orörda. */
function fx_(f, sep) {
  if (sep === ',') return f;
  var out = '', inStr = false;
  for (var i = 0; i < f.length; i++) {
    var c = f.charAt(i);
    if (c === '"') inStr = !inStr;
    out += (!inStr && c === ',') ? sep : c;
  }
  return out;
}

function buildOverview_(ss) {
  var ov = ss.getSheetByName(SHEET_OVERVIEW) || ss.insertSheet(SHEET_OVERVIEW);
  ov.clear();
  var sep = argSep_(ov);
  var L = "'" + SHEET_LEADS + "'!";
  var S = L + columnLetter_(col_('Status')) + ':' + columnLetter_(col_('Status'));
  var D = L + columnLetter_(col_('Inkommen')) + ':' + columnLetter_(col_('Inkommen'));
  var I = L + columnLetter_(col_('Intresse')) + ':' + columnLetter_(col_('Intresse'));
  var K = L + columnLetter_(col_('Källa')) + ':' + columnLetter_(col_('Källa'));

  var rows = [['LEADS – ÖVERSIKT', ''], ['', ''], ['Status', 'Antal']];
  STATUSES.forEach(function (s) { rows.push([s, '=COUNTIF(' + S + ',"' + s + '")']); });
  rows.push(['Totalt', '=COUNTA(' + S + ')-1']);
  rows.push(['', '']);
  rows.push(['Nyckeltal', '']);
  rows.push(['Konvertering till medlem', '=IFERROR(COUNTIF(' + S + ',"Blev medlem")/(COUNTA(' + S + ')-1),0)']);
  rows.push(['Leads senaste 30 dagar', '=COUNTIF(' + D + ',">="&TODAY()-30)']);
  rows.push(['Leads denna månad', '=COUNTIFS(' + D + ',">="&EOMONTH(TODAY(),-1)+1,' + D + ',"<="&EOMONTH(TODAY(),0)+1)']);
  rows.push(['Väntar på första kontakt', '=COUNTIF(' + S + ',"Ny")']);
  rows.forEach(function (r, i) {
    ov.getRange(i + 1, 1).setValue(r[0]);
    if (String(r[1]).charAt(0) === '=') ov.getRange(i + 1, 2).setFormula(fx_(r[1], sep));
    else ov.getRange(i + 1, 2).setValue(r[1]);
  });

  var r0 = rows.length + 2;
  ov.getRange(r0, 1).setValue('Per intresse');
  ov.getRange(r0 + 1, 1).setFormula(fx_('=IFERROR(QUERY(' + L + 'A:' + columnLetter_(COLS.length) + ',"select ' + columnLetter_(col_('Intresse')) +
    ', count(' + columnLetter_(col_('ID')) + ') where ' + columnLetter_(col_('ID')) +
    ' is not null group by ' + columnLetter_(col_('Intresse')) + ' order by count(' + columnLetter_(col_('ID')) +
    ') desc label count(' + columnLetter_(col_('ID')) + ') \'Antal\'",1),"")', sep));
  ov.getRange(r0, 4).setValue('Per källa');
  ov.getRange(r0 + 1, 4).setFormula(fx_('=IFERROR(QUERY(' + L + 'A:' + columnLetter_(COLS.length) + ',"select ' + columnLetter_(col_('Källa')) +
    ', count(' + columnLetter_(col_('ID')) + ') where ' + columnLetter_(col_('ID')) +
    ' is not null group by ' + columnLetter_(col_('Källa')) + ' order by count(' + columnLetter_(col_('ID')) +
    ') desc label count(' + columnLetter_(col_('ID')) + ') \'Antal\'",1),"")', sep));

  ov.getRange('A1').setFontSize(14).setFontWeight('bold');
  ov.getRange('A3:B3').setFontWeight('bold');
  ov.getRange(4 + STATUSES.length, 1, 1, 2).setFontWeight('bold');
  ov.getRange(6 + STATUSES.length, 1).setFontWeight('bold');
  ov.getRange(7 + STATUSES.length, 2).setNumberFormat('0%');
  ov.getRange(r0, 1).setFontWeight('bold');
  ov.getRange(r0, 4).setFontWeight('bold');
  ov.setColumnWidth(1, 220); ov.setColumnWidth(2, 80); ov.setColumnWidth(4, 200);
}

/** Kör en gång efter setup: daglig påminnelse + månatlig GDPR-rensning. */
function installTriggers() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    var f = t.getHandlerFunction();
    if (f === 'dailyReminder' || f === 'anonymizeOldLeads') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('dailyReminder').timeBased().everyDays(1).atHour(KONFIG.REMINDER_HOUR).create();
  ScriptApp.newTrigger('anonymizeOldLeads').timeBased().onMonthDay(1).atHour(3).create();
}

// ===================== HJÄLPARE =====================

function getLeadsSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(SHEET_LEADS);
  if (!sh) { setup(); sh = ss.getSheetByName(SHEET_LEADS); }
  return sh;
}

function nextId_(sh) {
  var last = sh.getLastRow();
  if (last < 2) return 1;
  var ids = sh.getRange(2, col_('ID'), last - 1, 1).getValues();
  var max = 0;
  ids.forEach(function (r) { var v = Number(r[0]); if (v > max) max = v; });
  return max + 1;
}

function clean_(v, max) {
  return String(v == null ? '' : v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').trim().slice(0, max);
}

/** Förhindrar formelinjektion i arket (värden som börjar med = + - @). */
function safe_(v) {
  return /^[=+\-@]/.test(v) ? "'" + v : v;
}

function columnLetter_(n) {
  var s = '';
  while (n > 0) { var m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = (n - m - 1) / 26; }
  return s;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}


// ===================== META CONVERSIONS API =====================
// Skickar Lead-händelsen från servern med samma event_id som pixeln i webbläsaren,
// så att Meta räknar den en gång men får med leads som pixeln missar (annonsblockerare, iOS m.m.).
function sendMetaLead_(id, lead, d, testCode) {
  var token = PropertiesService.getScriptProperties().getProperty('META_CAPI_TOKEN');
  if (!token || !KONFIG.META_PIXEL_ID) return;                 // inte inställt → gör inget
  if (d.adConsent === false) return;                             // besökaren avböjde marknadsföringscookies

  var userData = { client_user_agent: clean_(d.userAgent, 400) };
  if (d.fbp) userData.fbp = clean_(d.fbp, 200);
  if (d.fbc) userData.fbc = clean_(d.fbc, 400);
  userData.external_id = [sha256_('lead-' + id)];
  if (KONFIG.META_CAPI_SEND_CONTACT) {
    if (lead.epost) userData.em = [sha256_(lead.epost.trim().toLowerCase())];
    var tel = String(lead.telefon || '').replace(/\D/g, '');
    if (tel) userData.ph = [sha256_(tel.replace(/^0/, '46'))];
    var parts = String(lead.namn || '').trim().toLowerCase().split(/\s+/);
    if (parts[0]) userData.fn = [sha256_(parts[0])];
    if (parts.length > 1) userData.ln = [sha256_(parts[parts.length - 1])];
  }

  var event = {
    event_name: 'Lead',
    event_time: Math.floor(Date.now() / 1000),
    action_source: 'website',
    event_id: clean_(d.eventId, 100) || ('lead-' + id),
    event_source_url: clean_(d.pageUrl, 500) || 'https://app.lerumsboxen.com/erbjudande',
    user_data: userData,
    custom_data: { content_name: 'Konsultation 12 mån', lead_source: clean_(lead.kalla, 200) }
  };
  var res = UrlFetchApp.fetch('https://graph.facebook.com/v21.0/' + KONFIG.META_PIXEL_ID + '/events', {
    method: 'post',
    contentType: 'application/json',
    payload: JSON.stringify(testCode ? { data: [event], access_token: token, test_event_code: testCode }
                                     : { data: [event], access_token: token }),
    muteHttpExceptions: true
  });
  var code = res.getResponseCode();
  if (code !== 200) console.error('metaCapi HTTP ' + code + ': ' + res.getContentText().slice(0, 500));
  else console.log('metaCapi OK lead #' + id + ' event_id ' + event.event_id);
}

function sha256_(text) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(text), Utilities.Charset.UTF_8);
  return bytes.map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}

// Testa kopplingen: kopiera testkoden från Events Manager → Testa händelser → Server,
// klistra in den nedan och kör funktionen från redigeraren. Händelsen syns bara som test.
function testMetaCapi() {
  var TESTKOD = 'KLISTRA_IN_TESTKOD';
  if (!PropertiesService.getScriptProperties().getProperty('META_CAPI_TOKEN')) {
    throw new Error('META_CAPI_TOKEN saknas i Skriptegenskaper');
  }
  sendMetaLead_('test', { namn: 'Test', telefon: '', epost: '', kalla: 'test' },
                { userAgent: 'Apps Script test', eventId: 'test-' + Date.now() }, TESTKOD);
}
