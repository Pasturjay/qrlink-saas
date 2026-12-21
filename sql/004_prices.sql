-- New monthly prices (kobo, US cents). Run once; yearly stays 10x monthly. You can change them later under Admin > Plans.
UPDATE plans SET price_ngn_kobo = 200000,  price_usd_cents = 200  WHERE code = 'starter';
UPDATE plans SET price_ngn_kobo = 500000,  price_usd_cents = 400  WHERE code = 'pro';
UPDATE plans SET price_ngn_kobo = 1200000, price_usd_cents = 900  WHERE code = 'business';
UPDATE plans SET price_ngn_kobo = 3000000, price_usd_cents = 1900 WHERE code = 'agency';
