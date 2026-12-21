-- FIRST sign up on your website with this email, THEN run this.
UPDATE users SET is_admin = 1 WHERE email = 'fecundintegrated@gmail.com';
UPDATE owners o JOIN users u ON u.owner_id = o.id SET o.plan = 'agency', o.plan_expires_at = NULL
 WHERE u.email = 'fecundintegrated@gmail.com';
SELECT email, is_admin FROM users WHERE email = 'fecundintegrated@gmail.com';
