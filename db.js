const Database = require('better-sqlite3');
const path = require('path');
const bcrypt = require('bcryptjs');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'bounceman.db');
let db;

function getDb() {
  if (!db) {
    const fs = require('fs');
    fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
    db = new Database(DB_PATH);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
  }
  return db;
}

function initialize() {
  const d = getDb();

  d.exec(`
    -- Users (admin/staff)
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'staff',
      phone TEXT,
      active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    -- Customers
    CREATE TABLE IF NOT EXISTS customers (
      id TEXT PRIMARY KEY,
      first_name TEXT NOT NULL,
      last_name TEXT NOT NULL,
      email TEXT,
      phone TEXT,
      address TEXT,
      city TEXT,
      state TEXT DEFAULT 'OK',
      zip TEXT,
      notes TEXT,
      source TEXT DEFAULT 'website',
      total_bookings INTEGER DEFAULT 0,
      total_revenue REAL DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    -- Equipment inventory
    CREATE TABLE IF NOT EXISTS equipment (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT UNIQUE NOT NULL,
      category TEXT NOT NULL DEFAULT 'bounce_house',
      description TEXT,
      short_description TEXT,
      dimensions TEXT,
      weight_lbs REAL,
      capacity_kids INTEGER,
      age_range TEXT,
      setup_time_min INTEGER DEFAULT 15,
      power_required TEXT DEFAULT '1 standard outlet',
      price_hourly REAL,
      price_4hr REAL,
      price_daily REAL NOT NULL,
      price_weekend REAL,
      price_overnight REAL,
      price_wet REAL,
      deposit_amount REAL DEFAULT 50,
      replacement_cost REAL,
      manufacturer TEXT,
      model TEXT,
      serial_number TEXT,
      purchase_date TEXT,
      condition TEXT DEFAULT 'excellent',
      status TEXT DEFAULT 'available',
      featured INTEGER DEFAULT 0,
      sort_order INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    -- Equipment images
    CREATE TABLE IF NOT EXISTS equipment_images (
      id TEXT PRIMARY KEY,
      equipment_id TEXT NOT NULL REFERENCES equipment(id) ON DELETE CASCADE,
      image_path TEXT NOT NULL,
      is_primary INTEGER DEFAULT 0,
      sort_order INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now'))
    );

    -- Equipment categories
    CREATE TABLE IF NOT EXISTS categories (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT UNIQUE NOT NULL,
      description TEXT,
      image_path TEXT,
      sort_order INTEGER DEFAULT 0,
      active INTEGER DEFAULT 1
    );

    -- Rental packages (bundle pricing)
    CREATE TABLE IF NOT EXISTS packages (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT UNIQUE NOT NULL,
      description TEXT,
      price REAL NOT NULL,
      discount_percent REAL DEFAULT 0,
      active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS package_items (
      id TEXT PRIMARY KEY,
      package_id TEXT NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
      equipment_id TEXT NOT NULL REFERENCES equipment(id) ON DELETE CASCADE
    );

    -- Bookings / Events
    CREATE TABLE IF NOT EXISTS bookings (
      id TEXT PRIMARY KEY,
      booking_number TEXT UNIQUE NOT NULL,
      customer_id TEXT NOT NULL REFERENCES customers(id),
      status TEXT NOT NULL DEFAULT 'pending',
      event_date TEXT NOT NULL,
      event_start_time TEXT NOT NULL,
      event_end_time TEXT NOT NULL,
      setup_time TEXT,
      pickup_time TEXT,
      event_type TEXT,
      venue_type TEXT DEFAULT 'residential',
      delivery_address TEXT,
      delivery_city TEXT,
      delivery_state TEXT DEFAULT 'OK',
      delivery_zip TEXT,
      delivery_notes TEXT,
      surface_type TEXT,
      power_available INTEGER DEFAULT 1,
      subtotal REAL NOT NULL DEFAULT 0,
      delivery_fee REAL DEFAULT 0,
      tax_amount REAL DEFAULT 0,
      tax_rate REAL DEFAULT 0,
      discount_amount REAL DEFAULT 0,
      discount_code TEXT,
      total REAL NOT NULL DEFAULT 0,
      deposit_amount REAL DEFAULT 0,
      deposit_paid INTEGER DEFAULT 0,
      balance_due REAL DEFAULT 0,
      damage_waiver INTEGER DEFAULT 0,
      damage_waiver_fee REAL DEFAULT 0,
      payment_status TEXT DEFAULT 'unpaid',
      payment_method TEXT,
      contract_signed INTEGER DEFAULT 0,
      contract_signed_at TEXT,
      contract_signature TEXT,
      assigned_crew TEXT,
      delivery_route_order INTEGER,
      internal_notes TEXT,
      weather_alert_sent INTEGER DEFAULT 0,
      review_requested INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    -- Booking line items
    CREATE TABLE IF NOT EXISTS booking_items (
      id TEXT PRIMARY KEY,
      booking_id TEXT NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
      equipment_id TEXT REFERENCES equipment(id),
      package_id TEXT REFERENCES packages(id),
      item_name TEXT NOT NULL,
      item_type TEXT DEFAULT 'equipment',
      quantity INTEGER DEFAULT 1,
      unit_price REAL NOT NULL,
      total_price REAL NOT NULL,
      duration_type TEXT DEFAULT 'daily',
      wet_option INTEGER DEFAULT 0
    );

    -- Payments
    CREATE TABLE IF NOT EXISTS payments (
      id TEXT PRIMARY KEY,
      booking_id TEXT NOT NULL REFERENCES bookings(id),
      customer_id TEXT NOT NULL REFERENCES customers(id),
      amount REAL NOT NULL,
      payment_type TEXT NOT NULL DEFAULT 'charge',
      payment_method TEXT NOT NULL,
      stripe_payment_id TEXT,
      stripe_charge_id TEXT,
      card_last4 TEXT,
      card_brand TEXT,
      status TEXT DEFAULT 'completed',
      refund_amount REAL DEFAULT 0,
      notes TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    -- Digital contracts
    CREATE TABLE IF NOT EXISTS contracts (
      id TEXT PRIMARY KEY,
      booking_id TEXT NOT NULL REFERENCES bookings(id),
      customer_id TEXT NOT NULL REFERENCES customers(id),
      template_id TEXT,
      content TEXT NOT NULL,
      signed INTEGER DEFAULT 0,
      signature_data TEXT,
      signed_at TEXT,
      signer_ip TEXT,
      signer_name TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    -- Contract templates
    CREATE TABLE IF NOT EXISTS contract_templates (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      content TEXT NOT NULL,
      is_default INTEGER DEFAULT 0,
      active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    -- Communication log
    CREATE TABLE IF NOT EXISTS communications (
      id TEXT PRIMARY KEY,
      customer_id TEXT REFERENCES customers(id),
      booking_id TEXT REFERENCES bookings(id),
      type TEXT NOT NULL,
      direction TEXT DEFAULT 'outbound',
      subject TEXT,
      body TEXT,
      recipient TEXT,
      status TEXT DEFAULT 'sent',
      sent_at TEXT DEFAULT (datetime('now')),
      opened_at TEXT,
      metadata TEXT
    );

    -- Email templates
    CREATE TABLE IF NOT EXISTS email_templates (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT UNIQUE NOT NULL,
      subject TEXT NOT NULL,
      body TEXT NOT NULL,
      trigger_event TEXT,
      active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now'))
    );

    -- Reviews
    CREATE TABLE IF NOT EXISTS reviews (
      id TEXT PRIMARY KEY,
      booking_id TEXT REFERENCES bookings(id),
      customer_id TEXT REFERENCES customers(id),
      rating INTEGER NOT NULL CHECK(rating >= 1 AND rating <= 5),
      comment TEXT,
      customer_name TEXT,
      approved INTEGER DEFAULT 0,
      featured INTEGER DEFAULT 0,
      response TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    -- Delivery routes
    CREATE TABLE IF NOT EXISTS delivery_routes (
      id TEXT PRIMARY KEY,
      route_date TEXT NOT NULL,
      route_type TEXT DEFAULT 'delivery',
      assigned_crew TEXT,
      status TEXT DEFAULT 'planned',
      notes TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS delivery_route_stops (
      id TEXT PRIMARY KEY,
      route_id TEXT NOT NULL REFERENCES delivery_routes(id) ON DELETE CASCADE,
      booking_id TEXT NOT NULL REFERENCES bookings(id),
      stop_order INTEGER NOT NULL,
      estimated_arrival TEXT,
      actual_arrival TEXT,
      status TEXT DEFAULT 'pending',
      notes TEXT
    );

    -- Equipment maintenance log
    CREATE TABLE IF NOT EXISTS maintenance_log (
      id TEXT PRIMARY KEY,
      equipment_id TEXT NOT NULL REFERENCES equipment(id),
      type TEXT NOT NULL DEFAULT 'inspection',
      description TEXT,
      cost REAL DEFAULT 0,
      performed_by TEXT,
      performed_at TEXT DEFAULT (datetime('now')),
      next_due TEXT,
      status TEXT DEFAULT 'completed'
    );

    -- Discount codes
    CREATE TABLE IF NOT EXISTS discount_codes (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      type TEXT DEFAULT 'percent',
      value REAL NOT NULL,
      min_order REAL DEFAULT 0,
      max_uses INTEGER,
      uses_count INTEGER DEFAULT 0,
      valid_from TEXT,
      valid_until TEXT,
      active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now'))
    );

    -- Delivery zones (pricing by area)
    CREATE TABLE IF NOT EXISTS delivery_zones (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      zip_codes TEXT NOT NULL,
      delivery_fee REAL NOT NULL DEFAULT 0,
      active INTEGER DEFAULT 1
    );

    -- Blocked dates
    CREATE TABLE IF NOT EXISTS blocked_dates (
      id TEXT PRIMARY KEY,
      date TEXT NOT NULL,
      reason TEXT,
      equipment_id TEXT REFERENCES equipment(id),
      created_at TEXT DEFAULT (datetime('now'))
    );

    -- Settings
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT DEFAULT (datetime('now'))
    );

    -- Activity log (audit trail)
    CREATE TABLE IF NOT EXISTS activity_log (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      action TEXT NOT NULL,
      entity_type TEXT,
      entity_id TEXT,
      details TEXT,
      ip_address TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );

    -- Walk-up events (per-kid pricing at tournaments, festivals, etc.)
    CREATE TABLE IF NOT EXISTS walk_up_events (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      event_date TEXT NOT NULL,
      location TEXT,
      price_per_kid REAL NOT NULL DEFAULT 15.00,
      active INTEGER DEFAULT 1,
      wristband_counter INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    -- Walk-up registrations (parent signs waiver + pays per kid)
    CREATE TABLE IF NOT EXISTS walk_up_registrations (
      id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL REFERENCES walk_up_events(id),
      parent_name TEXT NOT NULL,
      parent_phone TEXT,
      kid_count INTEGER NOT NULL DEFAULT 1,
      kid_names TEXT,
      waiver_signed INTEGER DEFAULT 0,
      waiver_signature TEXT,
      waiver_signed_at TEXT,
      signer_ip TEXT,
      wristband_start INTEGER,
      wristband_end INTEGER,
      stripe_session_id TEXT,
      stripe_payment_intent TEXT,
      amount_paid REAL,
      payment_status TEXT DEFAULT 'pending',
      slack_notified INTEGER DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now'))
    );
    -- Ad platform configuration
    CREATE TABLE IF NOT EXISTS ad_config (
      id TEXT PRIMARY KEY,
      platform TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT,
      updated_at TEXT DEFAULT (datetime('now'))
    );

    -- Ad campaigns
    CREATE TABLE IF NOT EXISTS ad_campaigns (
      id TEXT PRIMARY KEY,
      platform TEXT NOT NULL,
      platform_campaign_id TEXT,
      name TEXT NOT NULL,
      status TEXT DEFAULT 'paused',
      daily_budget REAL DEFAULT 5.00,
      target_keywords TEXT,
      target_audience TEXT,
      start_date TEXT,
      end_date TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    -- Ad performance data
    CREATE TABLE IF NOT EXISTS ad_performance (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      campaign_id TEXT REFERENCES ad_campaigns(id),
      date TEXT NOT NULL,
      impressions INTEGER DEFAULT 0,
      clicks INTEGER DEFAULT 0,
      spend REAL DEFAULT 0,
      conversions INTEGER DEFAULT 0,
      cost_per_click REAL DEFAULT 0,
      cost_per_conversion REAL DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now'))
    );

    -- Ad automation rules
    CREATE TABLE IF NOT EXISTS ad_rules (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT,
      rule_type TEXT NOT NULL,
      conditions TEXT,
      actions TEXT,
      enabled INTEGER DEFAULT 1,
      last_triggered TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );
  `);

  // Seed default settings
  // settings.tax_rate is deliberately NOT seeded. Sales tax is resolved per delivery
  // city by getTaxRate(); a single global rate has been wrong since we started
  // delivering outside Tonkawa. It was seeded at 0.085 and later 0.1025, and two early
  // bookings were charged the stale value. Drop it so nothing can pick it back up.
  try { d.prepare("DELETE FROM settings WHERE key = 'tax_rate'").run(); } catch (e) { /* fresh db */ }
  const insertSetting = d.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  const defaults = {
    'company_name': 'Bounce Man LLC',
    'company_email': 'nehi@birdherd.media',
    'company_phone': '',
    'company_address': '113 North Barrick Way, Tonkawa, OK 74653',
    'booking_lead_hours': '24',
    'max_booking_days_out': '180',
    'delivery_radius_miles': '50',
    'default_event_duration': '4',
    'operating_season_start': '04-01',
    'operating_season_end': '11-30',
    'damage_waiver_fee': '15',
    'deposit_percent': '50',
    'halfday_hours': '4',
    'halfday_morning_start': '09:00',
    'halfday_morning_end': '13:00',
    'halfday_afternoon_start': '15:00',
    'halfday_afternoon_end': '19:00',
    'blocked_weekdays': '0',
    'cancellation_hours': '48',
    'weekday_special_active': '1',
    'weekday_special_start': '2026-08-01',
    'weekday_special_end': '2026-08-31',
    'weekday_special_days': '1,2,3,4,5',
    'weekday_special_label': 'Last Month of Summer Special',
    'auto_confirm_bookings': '0',
    'review_request_delay_hours': '24',
    'weather_alert_enabled': '1',
    'stripe_public_key': '',
    'stripe_secret_key': '',
    'stripe_webhook_secret': '',
    'smtp_host': 'mail.smtp2go.com',
    'smtp_port': '2525',
    'smtp_user': '',
    'smtp_pass': '',
    'smtp_from': 'bookings@bouncemanrentals.com',
    'google_analytics_id': '',
    'facebook_pixel_id': '',
    'primary_color': '#FF6B35',
    'secondary_color': '#004E89',
    'meta_title': 'Bounce Man Rentals - Party Equipment Rental in Tonkawa, OK',
    'meta_description': 'Bounce house rentals, water slides, and party equipment for Tonkawa, Ponca City, Stillwater and surrounding Oklahoma areas.',
    'pricing_info': 'Bounce Man Party Rentals - Tonkawa, OK\n\nBounce House: $150 (4hr) / $200 (full day) / $225 (overnight)\nCombo (bounce + slide): $250 (4hr) / $325 (full day) / $350 (overnight)\nWater Slide: $300 (4hr) / $375 (full day) / $400 (overnight)\nBluetooth Party Speaker: $50 (4hr) / $75 (full day)\n\nFREE delivery in Tonkawa! Nearby areas $35-65.\n\nBook at bouncemanrentals.com or call (580) 308-9288',
    'event_base_url': 'https://bouncemanrentals.com/event'
  };

  for (const [key, value] of Object.entries(defaults)) {
    insertSetting.run(key, value);
  }

  // Sync env-based settings (overwrite DB value if env is set)
  const updateSetting = d.prepare('UPDATE settings SET value = ? WHERE key = ?');
  if (process.env.FB_PIXEL_ID) updateSetting.run(process.env.FB_PIXEL_ID, 'facebook_pixel_id');

  // Seed default admin user
  const adminExists = d.prepare('SELECT id FROM users WHERE role = ?').get('admin');
  if (!adminExists) {
    const { v4: uuid } = require('uuid');
    // MED-2: Use env var for initial admin password — never hardcode credentials
    const defaultPassword = process.env.ADMIN_INITIAL_PASSWORD || require('crypto').randomBytes(16).toString('hex');
    if (!process.env.ADMIN_INITIAL_PASSWORD) {
      console.log('[SECURITY] Generated random admin password:', defaultPassword);
      console.log('[SECURITY] Set ADMIN_INITIAL_PASSWORD in .env to control this');
    }
    const hash = bcrypt.hashSync(defaultPassword, 10);
    d.prepare('INSERT INTO users (id, email, password_hash, name, role) VALUES (?, ?, ?, ?, ?)').run(
      uuid(), 'nehi@birdherd.media', hash, 'Nehemiah Reese', 'admin'
    );
    console.log('[DB] Default admin user created: nehi@birdherd.media');
  }

  // Seed default categories (only if table is empty)
  const { v4: uuid } = require('uuid');
  const catCount = d.prepare('SELECT COUNT(*) as c FROM categories').get().c;
  if (catCount === 0) {
    const catInsert = d.prepare('INSERT INTO categories (id, name, slug, description, sort_order) VALUES (?, ?, ?, ?, ?)');
    const cats = [
      ['Bounce Houses', 'bounce_houses', 'Standard and themed bounce houses for all ages', 1],
      ['Combo Units', 'combo_units', 'Bounce house and slide combo units', 2],
      ['Water Slides', 'water_slides', 'Water slides and wet/dry combos for summer fun', 3],
      ['Obstacle Courses', 'obstacle_courses', 'Inflatable obstacle courses for competitive fun', 4],
      ['Interactive Games', 'interactive_games', 'Interactive inflatable games and challenges', 5],
      ['Add-Ons', 'add_ons', 'Tables, chairs, generators, and accessories', 6]
    ];
    for (const [name, slug, desc, order] of cats) {
      catInsert.run(uuid(), name, slug, desc, order);
    }
  }

  // Seed default email templates
  const emailInsert = d.prepare('INSERT OR IGNORE INTO email_templates (id, name, slug, subject, body, trigger_event, active) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const templates = [
    ['Booking Confirmation', 'booking-confirmation', 'Your Bounce Man Rental is Confirmed! ({{booking_number}})',
      'Hi {{customer_first_name}},\n\nYour booking #{{booking_number}} has been confirmed!\n\nEvent Date: {{event_date}}\nTime: {{event_start_time}} - {{event_end_time}}\nItems: {{items_list}}\nTotal: ${{total}}\n\nDelivery Address: {{delivery_address}}\n\nPlease sign your rental agreement here: {{contract_link}}\n\nThank you for choosing Bounce Man!\n\n- Bounce Man LLC\n{{company_phone}}',
      'booking_confirmed', 1],
    ['Payment Receipt', 'payment-receipt', 'Payment Received - Bounce Man Rental ({{booking_number}})',
      'Hi {{customer_first_name}},\n\nWe received your payment of ${{payment_amount}} for booking #{{booking_number}}.\n\nPayment Method: {{payment_method}}\nRemaining Balance: ${{balance_due}}\n\nThank you!\n\n- Bounce Man LLC',
      'payment_received', 1],
    ['Delivery Reminder', 'delivery-reminder', 'Your Bounce Man Rental is Tomorrow! ({{booking_number}})',
      'Hi {{customer_first_name}},\n\nJust a reminder — your rental delivery is scheduled for tomorrow!\n\nDate: {{event_date}}\nEstimated Delivery: {{setup_time}}\nItems: {{items_list}}\n\nPlease make sure:\n- The setup area is clear and accessible\n- A power outlet is available within 100 feet\n- An adult 18+ is present for delivery\n\nSee you tomorrow!\n\n- Bounce Man LLC\n{{company_phone}}',
      'delivery_reminder', 1],
    ['Review Request', 'review-request', 'How was your Bounce Man experience?',
      'Hi {{customer_first_name}},\n\nThank you for choosing Bounce Man for your event! We hope everyone had a blast.\n\nWould you take a moment to leave us a review? It helps other families find us!\n\n{{review_link}}\n\nThank you!\n\n- Bounce Man LLC',
      'post_event', 1],
    ['Weather Alert', 'weather-alert', 'Weather Update for Your Bounce Man Rental ({{booking_number}})',
      'Hi {{customer_first_name}},\n\nWe\'re monitoring weather conditions for your upcoming event on {{event_date}}.\n\n{{weather_message}}\n\nPlease contact us if you\'d like to reschedule.\n\n- Bounce Man LLC\n{{company_phone}}',
      'weather_alert', 1],
    ['Booking Quote', 'booking-quote', 'Your Bounce Man Rental Quote ({{booking_number}})',
      'Hi {{customer_first_name}},\n\nThanks for your interest in Bounce Man!\n\nHere\'s your quote:\n\nItems: {{items_list}}\nEvent Date: {{event_date}}\nSubtotal: ${{subtotal}}\nDelivery: ${{delivery_fee}}\nTax: ${{tax_amount}}\nTotal: ${{total}}\n\nReady to book? Click here: {{booking_link}}\n\nThis quote is valid for 7 days.\n\n- Bounce Man LLC\n{{company_phone}}',
      'quote_created', 1],
    ['Contract Reminder', 'contract-reminder', 'Please Sign Your Rental Agreement ({{booking_number}})',
      'Hi {{customer_first_name}},\n\nWe noticed you haven\'t signed your rental agreement yet for booking #{{booking_number}} on {{event_date}}.\n\nPlease sign here: {{contract_link}}\n\nWe need the signed agreement before we can confirm delivery.\n\nThank you!\n\n- Bounce Man LLC',
      'contract_reminder', 1]
  ];
  for (const [name, slug, subject, body, trigger, active] of templates) {
    emailInsert.run(uuid(), name, slug, subject, body, trigger, active);
  }

  // Seed default contract template
  const contractInsert = d.prepare('INSERT OR IGNORE INTO contract_templates (id, name, content, is_default, active) VALUES (?, ?, ?, ?, ?)');
  const contractExists = d.prepare('SELECT id FROM contract_templates WHERE is_default = 1').get();
  {
    const contractContent = [
      'BOUNCE MAN LLC — RENTAL AGREEMENT',
      '',
      'This Rental Agreement ("Agreement") is entered into between Bounce Man LLC ("Company") and the undersigned customer ("Renter").',
      '',
      'BOOKING DETAILS:',
      'Booking #: {{booking_number}}',
      'Event Date: {{event_date}}',
      'Event Time: {{event_start_time}} – {{event_end_time}}',
      'Delivery Address: {{delivery_address}}',
      'Equipment: {{items_list}}',
      '',
      'TERMS AND CONDITIONS:',
      '',
      '1. RENTAL PERIOD: The rental period begins at the scheduled delivery time and ends at the scheduled pickup time.',
      '',
      '2. SUPERVISION: Renter agrees to provide adult supervision (18+) at all times while equipment is in use.',
      '',
      '3. SAFETY: No shoes, sharp objects, silly string, or food/drinks on or in equipment. Maximum capacity must be observed.',
      '',
      '4. WEATHER: Equipment must not be used in rain, high winds (over 15 mph), lightning, or severe weather.',
      '',
      '5. SETUP: Renter will provide a flat, clear area free of debris. A standard 110V outlet within 100 feet is required.',
      '',
      '6. ANCHORING & UNDERGROUND HAZARDS: For everyone\'s safety, each unit is anchored with stakes driven roughly 18–24 inches into the ground at several points (typically six or more). Renter is responsible for locating and marking all underground hazards before setup — including sprinkler/irrigation lines, buried utility or electrical lines, septic systems, and any other buried obstacles (call 811 if unsure). Bounce Man LLC is not responsible for damage to underground systems. Stakes must be driven fully and correctly; units cannot be installed with shortened or angled stakes. If an area cannot be safely staked, sandbags/weights may be required at additional cost, or the Company may decline setup — treated as a Renter cancellation with no refund.',
      '',
      '7. DAMAGE/LOSS: Renter is responsible for damage beyond normal wear. Replacement costs billed at current value.',
      '',
      '8. CANCELLATION: All deposits are non-refundable but may be applied toward a future rental date if you need to reschedule. If Bounce Man LLC cancels due to weather or conditions on our end, your payment will be applied to a rescheduled date at no extra charge. Cancellations caused by the Renter — including a setup area that cannot be safely staked or is not properly prepared (see Section 6) — are non-refundable.',
      '',
      '9. LIABILITY WAIVER: Renter assumes all risk. Renter holds Bounce Man LLC harmless from any claims or injuries.',
      '',
      '10. INDEMNIFICATION: Renter indemnifies Bounce Man LLC, its owners, employees, and agents from any liability.',
      '',
      '11. PAYMENT: Total rental amount is due as agreed. A 50% non-refundable deposit is required at booking. Remaining balance is due on delivery day.',
      '',
      'TOTAL: ${{total}}',
      'DEPOSIT: ${{deposit_amount}}',
      '',
      'By signing below, Renter acknowledges they have read and agree to all terms.',
      '',
      'Renter Signature: ________________________  Date: ____________',
      'Renter Name (Print): {{customer_name}}'
    ].join('\n');
    if (!contractExists) {
      contractInsert.run(uuid(), 'Standard Rental Agreement', contractContent, 1, 1);
    }
    // Keep the default agreement in sync with the canonical text above. Bump
    // CONTRACT_VERSION whenever contractContent changes; it re-applies on next boot.
    const CONTRACT_VERSION = '2026-07-13c';
    const curVer = (d.prepare("SELECT value FROM settings WHERE key = 'contract_version'").get() || {}).value;
    if (curVer !== CONTRACT_VERSION) {
      try {
        d.prepare('UPDATE contract_templates SET content = ? WHERE is_default = 1').run(contractContent);
        d.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('contract_version', ?)").run(CONTRACT_VERSION);
      } catch (e) { /* noop */ }
    }
  }

  // Seed default delivery zones
  const zoneInsert = d.prepare('INSERT OR IGNORE INTO delivery_zones (id, name, zip_codes, delivery_fee, active) VALUES (?, ?, ?, ?, ?)');
  const zoneExists = d.prepare('SELECT id FROM delivery_zones LIMIT 1').get();
  if (!zoneExists) {
    zoneInsert.run(uuid(), 'Local (FREE Delivery)', '74653,74601,74602,74604,74631,74647,74632,74641', 0, 1);
    zoneInsert.run(uuid(), 'Nearby ($35)', '74073,74644,74646,74651,74630', 35, 1);
    zoneInsert.run(uuid(), 'Extended ($65)', '74074,74075,74076,74078,74058,74056', 65, 1);
  }

  // Seed default ad rules (all disabled)
  const adRulesCount = d.prepare('SELECT COUNT(*) as c FROM ad_rules').get().c;
  if (adRulesCount === 0) {
    const ruleInsert = d.prepare('INSERT OR IGNORE INTO ad_rules (id, name, description, rule_type, conditions, actions, enabled) VALUES (?, ?, ?, ?, ?, ?, 0)');
    ruleInsert.run(uuid(), 'Auto-Pause on Full Weekends', 'When all equipment is booked for Saturday, pause ads for that week', 'availability', JSON.stringify({condition:'all_equipment_booked',day:'saturday'}), JSON.stringify({action:'pause_all_campaigns'}));
    ruleInsert.run(uuid(), 'Weekend Budget Boost', 'Increase budget 50% on Thursday and Friday', 'schedule', JSON.stringify({days:['thursday','friday']}), JSON.stringify({action:'increase_budget',percent:50}));
    ruleInsert.run(uuid(), 'Seasonal Scaling', 'Full budget May-Sep, 50% Oct-Apr', 'schedule', JSON.stringify({full_months:[5,6,7,8,9],half_months:[1,2,3,4,10,11,12]}), JSON.stringify({action:'scale_budget',full:1.0,half:0.5}));
    ruleInsert.run(uuid(), 'Low Inventory Alert', 'Reduce budget when fewer than 2 units available', 'inventory', JSON.stringify({condition:'available_units_lt',threshold:2}), JSON.stringify({action:'reduce_budget',percent:50}));
  }

  // Migration: add bot_paused column to communications
  try {
    d.prepare('ALTER TABLE communications ADD COLUMN bot_paused INTEGER DEFAULT 0').run();
  } catch { /* column already exists */ }

  // Migration: add sms_consent column to bookings
  try {
    d.prepare('ALTER TABLE bookings ADD COLUMN sms_consent INTEGER DEFAULT 0').run();
  } catch { /* column already exists */ }

  // Migration: add tax_exempt_claimed column to bookings
  try {
    d.prepare('ALTER TABLE bookings ADD COLUMN tax_exempt_claimed INTEGER DEFAULT 0').run();
  } catch { /* column already exists */ }

  // Migration: add tax_exempt columns to customers
  try {
    d.prepare('ALTER TABLE customers ADD COLUMN tax_exempt INTEGER DEFAULT 0').run();
  } catch { /* column already exists */ }
  try {
    d.prepare('ALTER TABLE customers ADD COLUMN tax_exempt_cert TEXT').run();
  } catch { /* column already exists */ }


  // Migration: recurring obligations — money that leaves on a schedule (storage rent,
  // the loan repayment to Reagan, personal rent). kind decides the accounting:
  //   expense   = real business cost, books to expenses
  //   liability = repays a debt whose asset was already expensed (do NOT expense again)
  //   draw      = owner's personal money (never a business deduction)
  // All three reduce Safe to Spend; only 'expense' touches the P&L.
  try {
    d.prepare(`CREATE TABLE IF NOT EXISTS recurring_obligations (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      amount REAL NOT NULL,
      kind TEXT NOT NULL DEFAULT 'expense',
      category TEXT,
      day_of_month INTEGER NOT NULL DEFAULT 1,
      payment_method TEXT,
      start_month TEXT,
      end_month TEXT,
      principal REAL,
      active INTEGER DEFAULT 1,
      notes TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    )`).run();
  } catch { /* already exists */ }

  // Migration: one row per obligation per month actually paid. The UNIQUE key is what
  // stops a double payment, and its absence is what makes Safe to Spend reserve.
  try {
    d.prepare(`CREATE TABLE IF NOT EXISTS recurring_payments (
      id TEXT PRIMARY KEY,
      obligation_id TEXT NOT NULL,
      period TEXT NOT NULL,
      amount REAL NOT NULL,
      paid_date TEXT NOT NULL,
      expense_id TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      UNIQUE(obligation_id, period)
    )`).run();
  } catch { /* already exists */ }

  // Migration: booking_leads — everything a customer typed, kept even when they never
  // finish. POST /booking/review already receives their name, email, phone, address, date
  // and units, and until now persisted NONE of it: the first write of customer data was at
  // /booking/submit. So anyone who reached the review page, saw the total and walked away
  // left no trace at all — which is exactly the population worth understanding.
  // A lead is keyed on (email, event_date) so revisiting the page updates rather than
  // duplicates, and 'converted' flips when they go on to submit.
  try {
    d.prepare(`CREATE TABLE IF NOT EXISTS booking_leads (
      id TEXT PRIMARY KEY,
      first_name TEXT, last_name TEXT, email TEXT, phone TEXT,
      delivery_address TEXT, delivery_city TEXT, delivery_zip TEXT,
      event_date TEXT, rental_duration TEXT, event_start_time TEXT, event_end_time TEXT,
      venue_type TEXT, surface_type TEXT,
      item_names TEXT, equipment_ids TEXT,
      subtotal REAL, delivery_fee REAL, tax_amount REAL, total REAL, deposit_amount REAL,
      discount_code TEXT,
      converted INTEGER DEFAULT 0,
      booking_number TEXT,
      reached_review_at TEXT DEFAULT (datetime('now')),
      last_seen_at TEXT DEFAULT (datetime('now')),
      user_agent TEXT
    )`).run();
    d.prepare('CREATE UNIQUE INDEX IF NOT EXISTS idx_leads_email_date ON booking_leads(email, event_date)').run();
  } catch { /* already exists */ }

  // Migration: blocked_numbers table for spam call filtering
  try {
    d.prepare(`CREATE TABLE IF NOT EXISTS blocked_numbers (
      id TEXT PRIMARY KEY,
      number TEXT UNIQUE NOT NULL,
      reason TEXT,
      auto_blocked INTEGER DEFAULT 0,
      blocked_at TEXT DEFAULT (datetime('now'))
    )`).run();
  } catch { /* already exists */ }

  // Migration: call_log table for inbound call tracking
  try {
    d.prepare(`CREATE TABLE IF NOT EXISTS call_log (
      id TEXT PRIMARY KEY,
      caller_number TEXT NOT NULL,
      vapi_call_id TEXT,
      status TEXT NOT NULL,
      block_reason TEXT,
      called_at TEXT DEFAULT (datetime('now'))
    )`).run();
  } catch { /* already exists */ }


  // Migration: some units are full-day only. Soft play is many pieces to unload,
  // arrange and sanitise — a half-day trip earns 65% of the money for 100% of the
  // labour. Without this flag getPrice() INVENTS a half-day rate at 65% of daily
  // whenever price_4hr is null, so leaving the field blank silently offers the
  // discount rather than hiding the option.
  try { d.prepare('ALTER TABLE equipment ADD COLUMN full_day_only INTEGER DEFAULT 0').run(); } catch {}

  // Migration: attribution on the CUSTOMER, not just the booking.
  // A lead who fills in the coupon popup and never books had no origin recorded
  // anywhere — which is backwards, because the top of the funnel is exactly where
  // ad spend lands. The cookie is already set on the page load before the popup
  // even appears, so the data was there; nothing was reading it.
  for (const col of [
    'attrib_source TEXT', 'attrib_gclid TEXT', 'attrib_fbclid TEXT',
    'attrib_utm_source TEXT', 'attrib_utm_medium TEXT', 'attrib_utm_campaign TEXT',
    'attrib_landing_page TEXT', 'attrib_referrer TEXT', 'attrib_first_seen_at TEXT',
  ]) {
    try { d.prepare('ALTER TABLE customers ADD COLUMN ' + col).run(); } catch {}
  }

  // Migration: ad attribution. We spend ~$60/month across Google and Meta and could not
  // say whether it produced a single booking — `source` was empty on 29 of 31 rows and
  // no click ID was captured anywhere in the app. All nullable on purpose: three test
  // suites INSERT into bookings and NOT NULL here would break them.
  for (const col of [
    'attrib_gclid TEXT',
    'attrib_fbclid TEXT',
    'attrib_utm_source TEXT',
    'attrib_utm_medium TEXT',
    'attrib_utm_campaign TEXT',
    'attrib_utm_term TEXT',
    'attrib_utm_content TEXT',
    'attrib_landing_page TEXT',
    'attrib_referrer TEXT',
    'attrib_first_seen_at TEXT',
  ]) {
    try {
      d.prepare('ALTER TABLE bookings ADD COLUMN ' + col).run();
    } catch {} // column already exists
  }
  // Historical rows predate any tracking. Mark them honestly rather than letting them
  // masquerade as 'organic' and quietly flatter whichever channel we compare against.
  try {
    d.prepare("UPDATE bookings SET source = 'unknown_pre_tracking' WHERE (source IS NULL OR source = '') AND created_at < '2026-08-03'").run();
  } catch {}

  // P0-5b: the Stripe checkout session was only ever recorded as a text marker inside
  // internal_notes, and two code paths parsed it back out with a regex. A free-text
  // field that decides whether a deposit counts as paid is one careless edit away from
  // losing a payment. This is the real column.
  try {
    d.prepare('ALTER TABLE bookings ADD COLUMN stripe_session_id TEXT').run();
  } catch {} // column already exists

  // Backfill from the markers, in JavaScript and with the SAME regex the readers use,
  // so the column and the fallback can never disagree about what the id is.
  //
  // The first version of this did it in SQL -- substr() from the marker to the end of
  // the string, then trim at the first newline. The gate caught what that actually
  // produced: ids with " | 2026-..." still attached, because internal_notes separates
  // entries with " | " as well as newlines. SQL string surgery has to assume a shape
  // for a free-text field, and a free-text field is exactly the thing that has no shape.
  //
  // Idempotent: it only ever fills a NULL, and it never touches internal_notes, so the
  // marker stays where it is and an older image rolled back onto this database works.
  try {
    const pending = d.prepare(`SELECT id, internal_notes FROM bookings
        WHERE stripe_session_id IS NULL
          AND instr(COALESCE(internal_notes, ''), 'stripe_session:cs_') > 0`).all();
    const setId = d.prepare(
      'UPDATE bookings SET stripe_session_id = ? WHERE id = ? AND stripe_session_id IS NULL');
    let filled = 0;
    for (const row of pending) {
      const m = String(row.internal_notes || '').match(/stripe_session:(cs_[a-zA-Z0-9_]+)/);
      if (m) { setId.run(m[1], row.id); filled++; }
    }
    if (filled) console.log('[DB] stripe_session_id backfilled for ' + filled + ' booking(s)');
  } catch (e) {
    console.error('[DB] stripe_session_id backfill failed:', e.message);
  }

  // Migration: add slack_reminder_sent_date to bookings (dedup delivery reminders)
  try {
    d.prepare('ALTER TABLE bookings ADD COLUMN slack_reminder_sent_date TEXT').run();
  } catch {} // column already exists
  try {
    d.prepare('ALTER TABLE bookings ADD COLUMN email_reminder_sent_date TEXT').run();
  } catch {} // column already exists
  // Migration: add Slack live card tracking columns
  try {
    d.prepare('ALTER TABLE bookings ADD COLUMN slack_message_ts TEXT').run();
  } catch {} // column already exists
  try {
    d.prepare('ALTER TABLE bookings ADD COLUMN slack_message_channel TEXT').run();
  } catch {} // column already exists
  // Migration: track the delivery-reminder card so we can update its Payment Status in place
  try { d.prepare('ALTER TABLE bookings ADD COLUMN slack_reminder_ts TEXT').run(); } catch {}
  try { d.prepare('ALTER TABLE bookings ADD COLUMN slack_reminder_channel TEXT').run(); } catch {}
  // Migration: track last-chance deposit reminder before an unpaid hold auto-releases
  try { d.prepare('ALTER TABLE bookings ADD COLUMN hold_reminder_sent INTEGER DEFAULT 0').run(); } catch {}
  try { d.prepare('ALTER TABLE bookings ADD COLUMN confirmation_email_sent INTEGER DEFAULT 0').run(); } catch {} // dedup confirmation email
  // Not every account on a Plaid connection belongs to this business. FNBOK returned two
  // accounts on one item: ....7636 is Bounce Man's operating account (178 txns back to April,
  // every Stripe payout), ....8287 belongs to True Light Christmas and was inflating this
  // dashboard's Total Cash Position by its balance. Excluded accounts still sync (harmless,
  // and the item covers both) but are left out of every total and hidden from the cards.
  try { db.exec("ALTER TABLE bank_accounts ADD COLUMN exclude_from_totals INTEGER DEFAULT 0"); } catch (e) { /* already applied */ }
  try { d.prepare('ALTER TABLE bookings ADD COLUMN surface_fee REAL DEFAULT 0').run(); } catch {} // 10% concrete/indoor surcharge
  // Migration: STORE the sales-tax jurisdiction decision (see lib/tax-decision.js). All nullable, no
  // defaults, no backfill: NULL = legacy row; consumers re-derive from delivery_city and label it unverified.
  for (const col of ['tax_basis TEXT', 'tax_county TEXT', 'tax_place TEXT', 'tax_state_rate REAL',
                     'tax_county_rate REAL', 'tax_city_rate REAL', 'tax_resolved_at TEXT']) {
    try { d.prepare('ALTER TABLE bookings ADD COLUMN ' + col).run(); } catch {} // column already exists
  }
  try { d.prepare('ALTER TABLE bookings ADD COLUMN hazard_check_sent INTEGER DEFAULT 0').run(); } catch {} // ~1wk-ahead underground-hazard text
  try { d.prepare('ALTER TABLE walk_up_registrations ADD COLUMN slack_card_ts TEXT').run(); } catch {}
  try { d.prepare('ALTER TABLE walk_up_registrations ADD COLUMN slack_card_channel TEXT').run(); } catch {}
  // Migration: track review source (internal vs google) + external id for Google reviews sync
  try { d.prepare("ALTER TABLE reviews ADD COLUMN source TEXT DEFAULT 'internal'").run(); } catch {}
  try { d.prepare('ALTER TABLE reviews ADD COLUMN external_id TEXT').run(); } catch {}
  // Reimbursement tracking on expenses (owner-paid business costs reimbursed from the BounceMan account)
  try { d.prepare('ALTER TABLE expenses ADD COLUMN reimbursable INTEGER DEFAULT 0').run(); } catch {}
  try { d.prepare('ALTER TABLE expenses ADD COLUMN reimbursed INTEGER DEFAULT 0').run(); } catch {}
  try { d.prepare('ALTER TABLE expenses ADD COLUMN reimbursed_date TEXT').run(); } catch {}
  d.prepare(`CREATE TABLE IF NOT EXISTS pending_slack_cards (
    phone TEXT PRIMARY KEY,
    channel TEXT,
    ts TEXT,
    first_name TEXT,
    event_id TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`).run();
  d.prepare(`CREATE TABLE IF NOT EXISTS expenses (
    id TEXT PRIMARY KEY,
    date TEXT NOT NULL,
    category TEXT NOT NULL,
    vendor TEXT,
    description TEXT NOT NULL,
    amount REAL NOT NULL,
    payment_method TEXT DEFAULT 'card',
    notes TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  )`).run();

  // -- Phase 1: Flexible Booking Migrations --

  // Migration: add event_end_date to bookings (multiday support)
  try { d.prepare('ALTER TABLE bookings ADD COLUMN event_end_date TEXT').run(); } catch(e) {}

  // Exemption proof belongs to the SALE, not the customer: the same customer can have
  // one exempt booking (church event, church cheque) and one taxable one (their kid's
  // birthday). Holding it only on the customer row meant an exemption silently applied
  // to every future booking they ever made.
  try { d.prepare('ALTER TABLE bookings ADD COLUMN tax_exempt_cert TEXT').run(); } catch(e) {}
  // Backfill from the customer record so existing exempt bookings keep their proof.
  try {
    d.prepare(`UPDATE bookings SET tax_exempt_cert = (
                 SELECT c.tax_exempt_cert FROM customers c WHERE c.id = bookings.customer_id
               )
               WHERE tax_exempt_claimed = 1
                 AND (tax_exempt_cert IS NULL OR tax_exempt_cert = '')`).run();
  } catch(e) {}

  // Migration: add rental_days to booking_items
  try { d.prepare('ALTER TABLE booking_items ADD COLUMN rental_days INTEGER DEFAULT 1').run(); } catch(e) {}

  // Migration: add equipment.quantity (number of units owned)
  try { d.prepare('ALTER TABLE equipment ADD COLUMN quantity INTEGER DEFAULT 1').run(); } catch(e) {}

  // Migration: add price_extra_day to equipment
  try { d.prepare('ALTER TABLE equipment ADD COLUMN price_extra_day REAL').run(); } catch(e) {}

  // Migration: ride-along ("add-on") pricing.
  // A unit with price_addon set is charged that flat rate when it goes out alongside a more
  // expensive unit, and its ordinary rate when it is booked on its own. Cornhole is the case
  // this exists for: $75 is fair for a trip made only for cornhole, $20 is fair when it rides
  // along on a delivery already happening.
  try { d.prepare('ALTER TABLE equipment ADD COLUMN price_addon REAL').run(); } catch(e) {}

  // Migration: how a unit's photo should fill its card.
  // The card styling used to key off category -- add-ons got object-fit:contain with padding,
  // because the speaker and generator are product cutouts on white and cropping them looks
  // broken. That assumption breaks for the branded cornhole set, which is a scene photo on
  // grass like the inflatables and should fill the card. Category was always the wrong
  // signal; the image is. NULL keeps the old category-based behaviour.
  try { d.prepare('ALTER TABLE equipment ADD COLUMN image_fit TEXT').run(); } catch(e) {}

  // Migration: demand_dates table for demand pricing hook
  d.prepare(`CREATE TABLE IF NOT EXISTS demand_dates (
    id TEXT PRIMARY KEY,
    date_start TEXT NOT NULL,
    date_end TEXT NOT NULL,
    multiplier REAL DEFAULT 1,
    surcharge REAL DEFAULT 0,
    label TEXT,
    active INTEGER DEFAULT 1
  )`).run();

  // Seed new settings (idempotent via INSERT OR IGNORE)
  insertSetting.run('buffer_min', '120');
  // R38: the window default stays 48 -- it is the right width for anyone who means to use
  // the rule -- but the rule itself ships OFF. Before this, seeding only the window meant a
  // fresh database started with a booking-REFUSING rule live, and the decision to keep it
  // off existed only as a hand-edited row in one database.
  insertSetting.run('wetdry_hours', '48');
  insertSetting.run('wetdry_rule_active', '0');
  insertSetting.run('extra_day_price', '0');

  // Seed per-unit extra-day rates (only if not already set)
  const extraDayRates = {
    'The Gauntlet': 150,
    'Buccaneer Bay': 150,
    'Blue Crush Slide': 90,
    'Tropical Combo Bounce & Slide': 75,
    'Monkey Jumper': 50,
    'Mini Castle Bounce House & Slide': 50,
  };
  const updateExtraDay = d.prepare('UPDATE equipment SET price_extra_day = ? WHERE name = ? AND price_extra_day IS NULL');
  for (const [name, rate] of Object.entries(extraDayRates)) {
    updateExtraDay.run(rate, name);
  }
  // --- Bank balance feed (feat/bank-balance-feed) ---
  d.prepare(`CREATE TABLE IF NOT EXISTS bank_accounts (
    id TEXT PRIMARY KEY,
    bank TEXT NOT NULL,
    name TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'checking',
    mask TEXT,
    balance REAL,
    available REAL,
    currency TEXT DEFAULT 'USD',
    status TEXT DEFAULT 'ok',
    last_synced TEXT,
    last_error TEXT,
    sort_order INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now'))
  )`).run();
  d.prepare(`CREATE TABLE IF NOT EXISTS bank_transactions (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL,
    posted_date TEXT,
    description TEXT,
    amount REAL,
    category TEXT,
    pending INTEGER DEFAULT 0,
    raw TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    UNIQUE(account_id, posted_date, description, amount)
  )`).run();

  d.prepare(`CREATE TABLE IF NOT EXISTS plaid_items (
    item_id TEXT PRIMARY KEY,
    institution_id TEXT,
    institution_name TEXT,
    access_token_enc TEXT NOT NULL,
    cursor TEXT,
    status TEXT DEFAULT 'ok',
    last_synced TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  )`).run();

  d.exec(`
    CREATE TABLE IF NOT EXISTS sms_threads (
      phone10 TEXT PRIMARY KEY,
      channel TEXT NOT NULL,
      thread_ts TEXT NOT NULL,
      customer_name TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT
    );
    CREATE TABLE IF NOT EXISTS slack_events_seen (
      event_key TEXT PRIMARY KEY,
      created_at TEXT DEFAULT (datetime('now'))
    );
    -- Messenger delivery dedupe. Meta retries an undelivered webhook event for up to
    -- 36 hours, so a slow LLM turn would otherwise double-reply to the customer.
    CREATE TABLE IF NOT EXISTS messenger_events_seen (
      event_key TEXT PRIMARY KEY,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS suggested_replies (
      id TEXT PRIMARY KEY,
      phone10 TEXT NOT NULL,
      channel TEXT,
      thread_ts TEXT,
      msg_ts TEXT,
      body TEXT NOT NULL,
      status TEXT DEFAULT 'pending',
      acted_by TEXT,
      acted_at TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );
    -- Outbound texts held back by quiet hours (see services/sms.js). A booking
    -- signed at 12:45 AM used to fire its deposit nudge ten minutes later; this
    -- parks the message instead and the scheduler drains it after 8 AM Central.
    CREATE TABLE IF NOT EXISTS sms_queue (
      id TEXT PRIMARY KEY,
      to_number TEXT NOT NULL,
      body TEXT NOT NULL,
      tag TEXT,
      opts_json TEXT,
      status TEXT DEFAULT 'queued',
      error TEXT,
      queued_at TEXT DEFAULT (datetime('now')),
      sent_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_sms_queue_status ON sms_queue(status, queued_at);
  `);

  // Fix the Portable Generator image. Its DB rows pointed at generator-1.jpg, but the
  // actual committed photo is generator.avif (generator-1.jpg never existed → broken
  // image). Point every generator image row at the real file and drop duplicate
  // (equipment, path) rows. Idempotent.
  try {
    const genId = (d.prepare("SELECT id FROM equipment WHERE name = 'Portable Generator'").get() || {}).id;
    if (genId) {
      d.prepare("UPDATE equipment_images SET image_path = '/assets/images/equipment/generator.avif' WHERE equipment_id = ?").run(genId);
    }
    d.prepare('DELETE FROM equipment_images WHERE rowid NOT IN (SELECT MIN(rowid) FROM equipment_images GROUP BY equipment_id, image_path)').run();
  } catch { /* noop */ }

  // Retire the Splash Party Package (owner dropped the generator bundle). Soft-delete so
  // the /packages route (WHERE active=1) hides it without losing history. Idempotent.
  try { d.prepare("UPDATE packages SET active = 0 WHERE slug = 'splash-party-package'").run(); } catch { /* noop */ }

  // Seed starter rental packages (idempotent — skips any package whose slug already exists).
  // Each package bundles a marquee unit with an under-selling add-on/second unit to raise
  // average order value. Prices are ~10% under the a-la-carte total. Item equipment_ids are
  // resolved by name so this works across environments (titan + prod share equipment names).
  const pkgExists = d.prepare('SELECT id FROM packages WHERE slug = ?');
  const pkgInsert = d.prepare('INSERT INTO packages (id, name, slug, description, price, discount_percent, active, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, datetime(\'now\'))');
  const pkgItemInsert = d.prepare('INSERT INTO package_items (id, package_id, equipment_id) VALUES (?, ?, ?)');
  const eqIdByName = (name) => (d.prepare('SELECT id FROM equipment WHERE name = ?').get(name) || {}).id;
  const starterPackages = [
    {
      name: 'Backyard Birthday Bash', slug: 'backyard-birthday-bash', price: 249,
      description: 'The classic kid\'s party combo: our Monkey Jumper bounce house plus the World\'s Loudest Bluetooth Speaker so the music is as big as the fun.',
      items: ['Monkey Jumper', 'Worlds Loudest Bluetooth Speaker'],
    },
    {
      name: 'Ultimate Field Day', slug: 'ultimate-field-day', price: 595,
      description: 'Built for churches, schools, and big events: The Gauntlet obstacle course for the older kids plus the Monkey Jumper bounce house for the little ones. Something for every age.',
      items: ['The Gauntlet', 'Monkey Jumper'],
    },
  ];
  for (const pkg of starterPackages) {
    if (pkgExists.get(pkg.slug)) continue;
    const eqIds = pkg.items.map(eqIdByName).filter(Boolean);
    if (eqIds.length !== pkg.items.length) continue; // equipment not seeded yet — skip, retry next boot
    const pid = uuid();
    pkgInsert.run(pid, pkg.name, pkg.slug, pkg.description, pkg.price, 0);
    for (const eqId of eqIds) pkgItemInsert.run(uuid(), pid, eqId);
  }

  // --- Office API (feature/office-api) ---
  // api_keys: server-to-server credentials for the office API. Only the sha256 hash of
  // the raw key is ever stored (key_prefix is a short indexed slice used to narrow the
  // lookup before a timingSafeEqual compare — see lib/api-keys.js). Refund limits are
  // per-key and nullable (NULL = no cap), set via scripts/api-key.js.
  d.exec(`
    CREATE TABLE IF NOT EXISTS api_keys (
      id TEXT PRIMARY KEY,
      name TEXT UNIQUE NOT NULL,
      key_prefix TEXT NOT NULL,
      key_hash TEXT NOT NULL,
      scopes TEXT NOT NULL DEFAULT '[]',
      max_refund_cents INTEGER,
      daily_refund_cap_cents INTEGER,
      active INTEGER DEFAULT 1,
      created_at TEXT DEFAULT (datetime('now')),
      last_used_at TEXT,
      revoked_at TEXT
    );

    -- Every office API write is required to carry a reason and an Idempotency-Key
    -- (see middleware/office-auth.js). response_json lets a retried request with the
    -- same (key_id, idempotency_key) replay the original response instead of
    -- re-executing the write.
    CREATE TABLE IF NOT EXISTS api_audit_log (
      id TEXT PRIMARY KEY,
      key_id TEXT NOT NULL,
      key_name TEXT NOT NULL,
      method TEXT NOT NULL,
      path TEXT NOT NULL,
      entity_type TEXT,
      entity_id TEXT,
      action TEXT,
      reason TEXT,
      idempotency_key TEXT,
      request_json TEXT,
      before_json TEXT,
      after_json TEXT,
      status_code INTEGER,
      response_json TEXT,
      stripe_object_id TEXT,
      ip TEXT,
      created_at TEXT DEFAULT (datetime('now'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_api_audit_key_idem ON api_audit_log(key_id, idempotency_key);

    -- Dedup table for Stripe webhook event delivery/retries (office API refund flow).
    CREATE TABLE IF NOT EXISTS stripe_events_seen (
      event_id TEXT PRIMARY KEY,
      created_at TEXT DEFAULT (datetime('now'))
    );
  `);

  // R5-L2: a 'processing' -> 'done' lifecycle for the row above. Previously a row's mere
  // EXISTENCE meant "seen" — inserted before work, deleted on failure — which made a
  // same-event-id duplicate that arrived while the FIRST delivery was still working (e.g.
  // waiting on the live Stripe lookup, up to several seconds) get an early 200
  // duplicate:true. Stripe then has no reason to ever redeliver an event this app hasn't
  // actually finished. Existing rows default to 'done' — every row that existed before
  // this column did was, by the old model, already fully processed (an incomplete one
  // would have been deleted, never left behind).
  if (!columnExists(d, 'stripe_events_seen', 'status')) {
    d.prepare("ALTER TABLE stripe_events_seen ADD COLUMN status TEXT NOT NULL DEFAULT 'done'").run();
  }

  // R6-L1: a per-DELIVERY-ATTEMPT token, set on the initial INSERT and again on every
  // reclaim UPDATE, so a redelivery that reclaims a stale 'processing' row and a still-
  // running earlier attempt on that SAME row can each be told apart — the earlier
  // attempt's own 'done' UPDATE and error/503 DELETE are scoped `AND attempt_id = ?`, so
  // finishing (or failing) after losing ownership can never touch the reclaimer's row.
  // Existing rows get NULL, which matches no attempt_id a live request could ever compare
  // against — harmless, since a pre-existing row is never 'processing' by the time this
  // migration runs (see the 'status' migration above).
  if (!columnExists(d, 'stripe_events_seen', 'attempt_id')) {
    d.prepare('ALTER TABLE stripe_events_seen ADD COLUMN attempt_id TEXT').run();
  }

  // Migration: track the dollar amount (in cents) a money-moving office API write
  // touched — refunds, manual payments, payment links — so a key's daily refund cap can
  // be summed straight off the audit trail instead of a second ledger.
  //
  // I1: guarded by PRAGMA table_info, not a try/catch that would swallow every error
  // (a real one — disk full, corrupt schema — not just "column already exists").
  if (!columnExists(d, 'api_audit_log', 'amount_cents')) {
    d.prepare('ALTER TABLE api_audit_log ADD COLUMN amount_cents INTEGER').run();
  }

  // Migration: canonical request hash (method + path + sorted-key JSON body), so a
  // reused Idempotency-Key with a DIFFERENT body can be told apart from a genuine
  // replay (M1) — middleware/office-auth.js returns 422 on mismatch instead of
  // replaying a stale success.
  if (!columnExists(d, 'api_audit_log', 'request_hash')) {
    d.prepare('ALTER TABLE api_audit_log ADD COLUMN request_hash TEXT').run();
  }

  // --- Office API refund ledger (C1) ---
  // Reserves a refund's amount against the key's daily cap and the payment's
  // refundable balance BEFORE Stripe is ever called (see routes/office.js), so
  // concurrent requests and client disconnects can't blow past a cap or leave a
  // successful refund with no record. See docs/office-api.md for the full design.
  d.exec(`
    CREATE TABLE IF NOT EXISTS office_refunds (
      id TEXT PRIMARY KEY,
      key_id TEXT NOT NULL,
      key_name TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      request_hash TEXT,
      booking_id TEXT NOT NULL,
      payment_id TEXT NOT NULL,
      amount_cents INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      stripe_refund_id TEXT,
      stripe_status TEXT,
      confirmed_by TEXT,
      reason TEXT,
      error TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_office_refunds_key_idem ON office_refunds(key_id, idempotency_key);
    CREATE INDEX IF NOT EXISTS idx_office_refunds_payment ON office_refunds(payment_id);
    CREATE INDEX IF NOT EXISTS idx_office_refunds_created ON office_refunds(created_at);
    CREATE INDEX IF NOT EXISTS idx_office_refunds_status ON office_refunds(status);
  `);

  // R2-C1: set only when a refund is finalized 'failed' because of a DEFINITIVE Stripe
  // error (lib/stripe-errors.js) — never for an ambiguous one, and never for a genuine
  // Stripe refund.status of 'failed'/'canceled' (those have no `error` at all). Lets
  // lib/refund-reconcile.js tell apart a row this app is already certain about from a
  // 'failed' row created by the OLD (pre-fix) code, which finalized every thrown error as
  // failed regardless of whether Stripe may have actually processed it — those legacy rows
  // need the same Stripe-side re-check as a 'needs_review' row, exactly once.
  if (!columnExists(d, 'office_refunds', 'error_classification')) {
    d.prepare('ALTER TABLE office_refunds ADD COLUMN error_classification TEXT').run();
  }

  // R2-M1: reserves a payment-link (key_id, idempotency_key) pair synchronously, in the
  // same style as office_refunds, BEFORE the Stripe Checkout Session call — a concurrent
  // duplicate request hits the UNIQUE index below and gets 409/replay instead of both
  // racing to create two Checkout Sessions with no audit row for the loser. expires_at is
  // stored so a retry recomputes the exact same value rather than a fresh "now + 24h" that
  // would make Stripe see a different idempotent request.
  d.exec(`
    CREATE TABLE IF NOT EXISTS office_payment_link_reservations (
      id TEXT PRIMARY KEY,
      key_id TEXT NOT NULL,
      idempotency_key TEXT NOT NULL,
      request_hash TEXT,
      booking_id TEXT NOT NULL,
      amount_cents INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      session_id TEXT,
      error TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_office_link_res_key_idem ON office_payment_link_reservations(key_id, idempotency_key);
  `);

  // L8: prune the Stripe webhook dedup table — it otherwise grows forever. 30 days is
  // far beyond Stripe's own retry window, so nothing live is ever at risk.
  try { d.prepare("DELETE FROM stripe_events_seen WHERE created_at < datetime('now', '-30 days')").run(); } catch { /* best-effort */ }

  // R2-L4/R3-L5: a busy_timeout so a BEGIN IMMEDIATE transaction (reserveRefund,
  // reservePaymentLink, the charge.refunded handler) blocks and retries internally for up
  // to 5s when another connection — today, only ever a script run against the same file;
  // in a hypothetical multi-process deployment, a second app instance — holds the write
  // lock, instead of surfacing SQLITE_BUSY as an immediate 500. 5000ms is also
  // better-sqlite3's own built-in default for a connection opened without an explicit
  // timeout, so this line's practical effect is making that value explicit and immune to
  // a future upstream default change, not raising it from some lower value. Set on every
  // call (cheap, idempotent per-connection pragma) so it's never accidentally skipped if
  // getDb() ever gains a code path that opens the connection without going through here
  // first. A write lock held longer than this (e.g. by a stalled script) makes other
  // requests wait out the full 5s before failing, and the event loop stays blocked for
  // that same window on the connection doing the waiting — tested at 7s/15s hold times:
  // I4: requests wait, then either succeed or return a JSON 500 (a 15s hold produced a
  // JSON 500 in testing) — not "still resolve correctly", which overstated it.
  d.pragma('busy_timeout = 5000');

  console.log('[DB] Database initialized successfully');
}

function columnExists(d, table, column) {
  return d.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
}

module.exports = { getDb, initialize };
