-- Devices that take a notification away again when Burrow says so (3.3): the Android app, told once a
-- waiting session was looked at. An app from before would show such a message as an empty notification.
ALTER TABLE push_subscriptions ADD COLUMN closes INTEGER NOT NULL DEFAULT 0;
