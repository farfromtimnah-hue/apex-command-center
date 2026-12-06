-- Public sign up: the website's three guided answers (kind of work, team size, what takes most of the
-- time), saved as JSON on the sign up row. Add only. NOT applied by the build; apply it once by hand.
-- The sign up works without it (the answers are then simply not kept).
ALTER TABLE billing_signups ADD COLUMN answers TEXT;
