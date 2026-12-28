#!/bin/bash
# Prepares a fresh Ubuntu server for Colophon: `sudo infra/server/setup.sh` (docs/server.md).
# Installs Docker, asks for the few things only the owner knows, and makes up every other
# secret. What you type stays in infra/server/.env on this server. Running it again keeps it.
set -euo pipefail
cd "$(dirname "$0")"
umask 077
env=${COLOPHON_ENV:-.env}

say() { printf '\n%s\n' "$*"; }
ask() { # ask <variable> <question> [default]
  local answer=''
  while [ -z "$answer" ]; do
    read -rp "$2${3:+ [$3]}: " answer
    answer=${answer:-${3:-}}
    [[ $answer != *[\'\"\$\\\ ]* ]] || { echo 'Without spaces, quotes, $ or \, please.'; answer=''; }
  done
  printf -v "$1" '%s' "$answer"
}
ask_secret() { # nothing shows while typing
  local answer=''
  while [ -z "$answer" ]; do read -rsp "$2 (hidden): " answer; echo; done
  printf -v "$1" '%s' "${answer// /}"
}
secret() { openssl rand -hex "${1:-24}"; }

if [ -z "${COLOPHON_ENV:-}" ]; then
  [ "$(id -u)" = 0 ] || { echo 'Please run this with sudo.'; exit 1; }
  say '1/3 Installing Docker and security updates…'
  apt-get update -q
  apt-get install -yq ca-certificates curl openssl age unattended-upgrades
  if ! command -v docker > /dev/null; then
    . /etc/os-release
    install -m 0755 -d /etc/apt/keyrings
    curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
    chmod a+r /etc/apt/keyrings/docker.asc
    echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu $VERSION_CODENAME stable" \
      > /etc/apt/sources.list.d/docker.list
    apt-get update -q
    apt-get install -yq docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  fi
  systemctl enable --now docker
  # Security updates install by themselves; if one needs a restart, at 04:00 in India.
  (
    umask 022
    printf '%s\n' 'Unattended-Upgrade::Automatic-Reboot "true";' \
      'Unattended-Upgrade::Automatic-Reboot-Time "22:30";' > /etc/apt/apt.conf.d/52colophon
    printf '%s\n' 'APT::Periodic::Update-Package-Lists "1";' \
      'APT::Periodic::Unattended-Upgrade "1";' > /etc/apt/apt.conf.d/20auto-upgrades
  )
fi

if [ -f "$env" ]; then
  say "Your settings are already in infra/server/$env; keeping them."
else
  say '2/3 A few questions.'
  ask DOMAIN 'Web address, like read.example.com'
  DOMAIN=${DOMAIN#https://}; DOMAIN=${DOMAIN%/}
  ask OWNER_EMAIL 'Your own email, for warnings about the server'
  ask GMAIL 'The Gmail address Colophon sends from'
  ask_secret GMAIL_PASSWORD 'Its app password (16 letters, not the normal password)'
  ask CONTACT_EMAIL 'Email shown to readers for questions' "$GMAIL"
  say 'Backups go to a storage service that is not this server (see docs/server.md).'
  read -rp 'Set that up now? [Y/n]: ' answer
  BACKUP_ENDPOINT='' BACKUP_REGION='' BACKUP_BUCKET='' BACKUP_ACCESS_KEY_ID='' BACKUP_SECRET_ACCESS_KEY=''
  if [[ ! $answer =~ ^[Nn] ]]; then
    ask BACKUP_ENDPOINT 'Endpoint, like https://s3.eu-central-003.backblazeb2.com'
    ask BACKUP_REGION 'Region, like eu-central-003'
    ask BACKUP_BUCKET 'Bucket name'
    ask BACKUP_ACCESS_KEY_ID 'Key ID'
    ask_secret BACKUP_SECRET_ACCESS_KEY 'Secret key'
  fi

  key=$(age-keygen 2> /dev/null)
  private=$(grep '^AGE-SECRET-KEY-' <<< "$key")
  public=$(sed -n 's/^# public key: //p' <<< "$key")
  cat > "$env.new" <<END
# Written by setup.sh. Never commit, copy or send this file.
DOMAIN=$DOMAIN
OWNER_EMAIL=$OWNER_EMAIL
CONTACT_EMAIL=$CONTACT_EMAIL
SMTP_URL=smtps://${GMAIL/@/%40}:$GMAIL_PASSWORD@smtp.gmail.com:465
MAIL_FROM='Colophon <$GMAIL>'

POSTGRES_PASSWORD=$(secret)
REDIS_PASSWORD=$(secret)
S3_ACCESS_KEY_ID=$(secret 10)
S3_SECRET_ACCESS_KEY=$(secret)
IMAGE_PROXY_KEYS=k1:$(secret 32)

BACKUP_PUBLIC_KEY=$public
BACKUP_ENDPOINT=$BACKUP_ENDPOINT
BACKUP_REGION=$BACKUP_REGION
BACKUP_BUCKET=$BACKUP_BUCKET
BACKUP_ACCESS_KEY_ID=$BACKUP_ACCESS_KEY_ID
BACKUP_SECRET_ACCESS_KEY=$BACKUP_SECRET_ACCESS_KEY

# Sign-ups stop here (docs/server.md says how this number was found).
MAX_ACCOUNTS=300
END
  say '================ THE KEY TO YOUR BACKUPS ================'
  echo "$private"
  say 'Save this line in your password manager or on paper, now. It is not kept on this
server, and without it no backup can ever be opened.'
  answer=''
  while [ "$answer" != saved ]; do read -rp 'Type "saved" when you have it: ' answer; done
  mv "$env.new" "$env"
fi

[ -n "${COLOPHON_ENV:-}" ] || say '3/3 Ready. Start Colophon with: sudo infra/server/colophon start'
