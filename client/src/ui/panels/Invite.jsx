import { useEffect, useMemo, useState } from 'react'

import { useBloxity } from '../../bloxity/BloxityContext'
import { getInviteLink, inviteFriend, refreshFriends, useFriends } from '../../bloxity/services'
import { useGame } from '../../store/game'
import { u } from '../format'
import { Button } from '../kit'
import { t } from '../i18n'
import PixelIcon from '../PixelIcon'

/**
 * Invite friends: a link that brings whoever opens it into this game and this server
 * (Boxity's invite link carries the room), to copy or share; and, signed in, your Boxity
 * friends with an INVITE button each (online ones first).
 */

/** Copies text: the clipboard API where allowed, else a hidden text field (an iframe often blocks the first). */
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const area = document.createElement('textarea')
    area.value = text
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    let ok
    try {
      ok = document.execCommand('copy')
    } catch {
      ok = false
    }
    area.remove()
    return ok
  }
}

/** Friends who can come now first: in a game, online, then offline. */
const STATUS_ORDER = { in_game: 0, online: 1, offline: 2 }

function statusText(presence) {
  if (presence?.status === 'in_game') return { text: presence.gameName ? t('Playing {game}', { game: presence.gameName }) : t('In a game'), color: '#7cff6b' }
  if (presence?.status === 'online') return { text: t('Online'), color: '#7cff6b' }
  return { text: t('Offline'), color: '#b8b8b8' }
}

function FriendRow({ friend, state, onInvite }) {
  const name = friend.displayName || friend.username || '?'
  const status = statusText(friend.presence)
  return (
    <div className="slot flex items-center" style={{ padding: `${u(6)} ${u(10)}`, gap: u(10) }}>
      <span className="mc-slot flex shrink-0 items-center justify-center overflow-hidden" style={{ width: u(40), height: u(40), padding: u(2) }}>
        {friend.pfp ? (
          <img src={friend.pfp} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} draggable={false} />
        ) : (
          <span className="mc-text" style={{ fontSize: u(20) }}>
            {name.slice(0, 1).toUpperCase()}
          </span>
        )}
      </span>
      <span className="flex min-w-0 flex-1 flex-col" style={{ gap: u(2) }}>
        <span className="txt-o truncate" style={{ fontSize: u(17), fontWeight: 700 }}>
          {name}
        </span>
        <span className="txt-o truncate" style={{ fontSize: u(12), color: status.color }}>
          {status.text}
        </span>
      </span>
      <Button
        color={state === 'sent' ? '#4a8f2c' : state === 'failed' ? '#d8443a' : '#3fae3a'}
        disabled={state === 'sending' || state === 'sent'}
        style={{ padding: `${u(6)} ${u(14)}`, fontSize: u(15), fontWeight: 700, minWidth: u(104) }}
        onClick={onInvite}
      >
        {state === 'sent' ? t('SENT ✓') : state === 'sending' ? '...' : state === 'failed' ? t('TRY AGAIN') : t('INVITE')}
      </Button>
    </div>
  )
}

export function InvitePanel() {
  const { isLoggedIn, login } = useBloxity()
  const friends = useFriends()
  const net = useGame((s) => s.net)
  // Built once when the popup opens: it carries the room you're in right now.
  const [link] = useState(() => getInviteLink() || `${window.location.origin}${window.location.pathname}`)
  const [copied, setCopied] = useState(false)
  const [invites, setInvites] = useState({})
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function'

  useEffect(() => {
    if (isLoggedIn) refreshFriends()
  }, [isLoggedIn])

  const sorted = useMemo(() => [...friends].sort((a, b) => (STATUS_ORDER[a.presence?.status] ?? 2) - (STATUS_ORDER[b.presence?.status] ?? 2)), [friends])

  const copy = async () => {
    const ok = await copyText(link)
    setCopied(ok ? 'yes' : 'no')
    setTimeout(() => setCopied(false), 2200)
  }
  const share = () => {
    navigator.share({ title: 'STRAFEX', text: t('Come fight with me in STRAFEX!'), url: link }).catch(() => {})
  }
  const invite = async (id) => {
    setInvites((s) => ({ ...s, [id]: 'sending' }))
    const ok = await inviteFriend(id)
    setInvites((s) => ({ ...s, [id]: ok ? 'sent' : 'failed' }))
  }

  return (
    <div className="flex flex-col" style={{ gap: u(12) }}>
      <div className="flex items-center" style={{ gap: u(12) }}>
        <PixelIcon name="invite" size={u(48)} className="" />
        <span className="txt-o" style={{ fontSize: u(15), lineHeight: 1.3 }}>
          {t('Play together! Friends who open your link join you on this server.')}
          {net.mode === 'online' && (
            <span style={{ color: '#bfe8ff' }}>
              {' '}
              {t('({n}/{max} here now)', { n: net.players, max: net.maxPlayers })}
            </span>
          )}
        </span>
      </div>

      <div className="flex flex-wrap items-center" style={{ gap: u(8) }}>
        <input className="invite-link mc-slot flex-1" readOnly value={link} onFocus={(e) => e.target.select()} aria-label={t('Invite link')} />
        <Button color={copied === 'no' ? '#d8443a' : '#3fa2ff'} style={{ padding: `${u(8)} ${u(18)}`, fontSize: u(17), fontWeight: 700 }} onClick={copy}>
          {copied === 'yes' ? t('COPIED ✓') : copied === 'no' ? t('SELECT AND COPY') : t('COPY LINK')}
        </Button>
        {canShare && (
          <Button color="#3fae3a" style={{ padding: `${u(8)} ${u(18)}`, fontSize: u(17), fontWeight: 700 }} onClick={share}>
            {t('SHARE')}
          </Button>
        )}
      </div>

      <span className="mc-title" style={{ fontSize: u(20), marginTop: u(4) }}>
        {t('YOUR BLOXITY FRIENDS')}
      </span>
      {!isLoggedIn ? (
        <div className="slot flex flex-wrap items-center justify-between" style={{ padding: u(12), gap: u(10) }}>
          <span className="txt-o" style={{ fontSize: u(14) }}>
            {t('Sign in to invite friends straight from your friends list.')}
          </span>
          <Button color="#e0a21b" style={{ padding: `${u(6)} ${u(16)}`, fontSize: u(15), fontWeight: 700 }} onClick={() => login()}>
            {t('SIGN IN')}
          </Button>
        </div>
      ) : sorted.length === 0 ? (
        <div className="slot txt-o" style={{ padding: u(12), fontSize: u(14) }}>
          {t('No Bloxity friends yet: send them your link!')}
        </div>
      ) : (
        <div className="flex flex-col" style={{ gap: u(6) }}>
          {sorted.map((f) => (
            <FriendRow key={f._id} friend={f} state={invites[f._id]} onInvite={() => invite(f._id)} />
          ))}
        </div>
      )}
    </div>
  )
}
