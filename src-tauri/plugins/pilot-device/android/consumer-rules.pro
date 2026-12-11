-keep class app.pilotthu.device.PilotDevicePlugin { *; }

# JavaMail loads these providers by class name from META-INF/javamail.providers.
-keep class com.sun.mail.imap.IMAPSSLStore { public <init>(...); }
-keep class com.sun.mail.smtp.SMTPSSLTransport { public <init>(...); }
-keep class com.sun.mail.handlers.** { public <init>(); }
