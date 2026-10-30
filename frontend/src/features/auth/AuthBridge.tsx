import { useEffect } from 'react'
import { useAuth } from '@clerk/react'
import { useNavigate } from 'react-router-dom'
import { registerAuth } from '../../api/auth'

/** Renders nothing. Hands Clerk's token getter to the api layer once and sends the user to /sign-in on a 401. */
export function AuthBridge() {
  const { getToken } = useAuth()
  const navigate = useNavigate()
  useEffect(() => registerAuth(() => getToken(), () => navigate('/sign-in', { replace: true })), [getToken, navigate])
  return null
}
