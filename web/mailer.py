"""E-mails sent by the website: only the code of "Forgot password?" (accounts.py) and the owner's
test e-mail (Admin → API). The website has no mail server of its own: it logs in to an e-mail
account the owner gives in Admin → API (kept in web/server-config.json with the other keys, the
password never shown again), for example:

- Gmail: smtp.gmail.com, port 465, the Gmail address and an *App password* (Google account →
  Security → 2-Step Verification → App passwords), not the usual password;
- a Hostinger mailbox: smtp.hostinger.com, port 465, the mailbox's address and password.

Port 465 is SSL from the start; any other port (587) starts plain and switches to TLS (STARTTLS).
Without an e-mail account the website sends nothing: "Forgot password?" then says to ask the admin.

LB_MAIL_OUTBOX (tests, a computer without e-mail): a file the e-mails are added to instead of
being sent.
"""
import os
import re
import smtplib
import ssl
import threading
from email.message import EmailMessage
from email.utils import formataddr, formatdate, make_msgid

import auth

PORTS = (465, 587, 25, 2525)
HOST_RE = re.compile(r'^(?=.{3,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$')
ADDRESS_RE = re.compile(r'^[^@\s<>"\',;]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,}$')

_lock = threading.Lock()


class MailError(Exception):
    pass


def settings(config=None):
    """The e-mail account: {host, port, user, password, name}. Empty strings when not given."""
    config = auth.config() if config is None else config
    try:
        port = int(config.get('mailPort') or 465)
    except (TypeError, ValueError):
        port = 465
    return {'host': str(config.get('mailHost') or '').strip(), 'port': port,
            'user': str(config.get('mailUser') or '').strip(), 'password': str(config.get('mailPassword') or ''),
            'name': str(config.get('mailName') or '').strip() or 'Lingua Books'}


def ready(config=None):
    """Can the website send e-mails?"""
    if os.environ.get('LB_MAIL_OUTBOX'):
        return True
    s = settings(config)
    return bool(s['host'] and s['user'] and s['password'])


def send(to, subject, text):
    """Send one plain-text e-mail. MailError says what went wrong, in plain words."""
    s = settings()
    if not ADDRESS_RE.match(str(to)):
        raise MailError('This is not an e-mail address.')
    msg = EmailMessage()
    sender = s['user'] if ADDRESS_RE.match(s['user']) else 'no-reply@localhost'
    msg['From'] = formataddr((s['name'], sender))
    msg['To'] = str(to)
    msg['Subject'] = subject
    msg['Date'] = formatdate(localtime=True)
    msg['Message-ID'] = make_msgid(domain=sender.rsplit('@', 1)[-1])
    msg.set_content(text)
    outbox = os.environ.get('LB_MAIL_OUTBOX')
    if outbox:
        with _lock, open(outbox, 'a', encoding='utf-8') as f:
            f.write(msg.as_string() + '\n.\n')
        return
    if not ready():
        raise MailError('No e-mail account is set (Admin → API → E-mail).')
    context = ssl.create_default_context()
    try:
        if s['port'] == 465:
            server = smtplib.SMTP_SSL(s['host'], s['port'], timeout=20, context=context)
        else:
            server = smtplib.SMTP(s['host'], s['port'], timeout=20)
        with server:
            if s['port'] != 465:
                server.starttls(context=context)
            server.login(s['user'], s['password'])
            server.send_message(msg)
    except smtplib.SMTPAuthenticationError:
        raise MailError('The e-mail server refused the address or password. (Gmail: use an App password.)')
    except smtplib.SMTPNotSupportedError:
        raise MailError('The e-mail server does not offer a secure connection on this port: try port 465.')
    except smtplib.SMTPException as e:
        raise MailError(f'The e-mail server said: {str(e)[:200]}')
    except (OSError, TimeoutError) as e:
        raise MailError(f'The e-mail server could not be reached ({s["host"]}:{s["port"]}: {e.__class__.__name__}).')


def send_later(to, subject, text, on_error=None):
    """send() in the background: the page does not wait, and an address with no account takes as
    long to answer as one with an account."""
    def run():
        try:
            send(to, subject, text)
        except MailError as e:
            if on_error:
                on_error(e)
    threading.Thread(target=run, daemon=True).start()
