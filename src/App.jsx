import {  useState, useEffect } from 'react'
import { supabase } from './lib/supabase'
import { useTabRouting } from './lib/router'
import Login from './pages/Login'
import SuperAdminDashboard from './pages/SuperAdminDashboard'
import OutletManagerDashboard from './pages/OutletManagerDashboard'
import SalesDashboard from './pages/SalesDashboard'
import MenuManager from './pages/MenuManager'
import OutletPOS from './pages/OutletPOS'
import OutletsManager from './pages/OutletsManager'
import StaffManager from './pages/StaffManager'
import OrderHistory from './pages/OrderHistory'
import Layout from './components/Layout'
import ComboManager from './pages/ComboManager'
import SystemHealth from './pages/SystemHealth'
import OffersManager from './pages/OffersManager'
import KDSConfig from './pages/KDSConfig'
import InventoryManager from './pages/InventoryManager'
import AddonManager from './pages/AddonManager'
import StaffBonusDashboard from './pages/StaffBonusDashboard'
import TargetLeaderboard from './pages/TargetLeaderboard'
import Orders from './pages/Orders'
import './App.css'

function App() {
  const [userProfile, setUserProfile] = useState(null)
  const [loading, setLoading] = useState(true)

  // Check for persisted session in localStorage, verify active Supabase Auth, sync DB profile, and check outlet status
  useEffect(() => {
    const checkSession = async () => {
      const saved = localStorage.getItem('ce_admin_profile')
      if (saved) {
        try {
          let parsed = JSON.parse(saved)

          // Ensure a valid authenticated Supabase session exists; otherwise mutations (e.g. KDS updates) fail as anon
          let { data: { session } } = await supabase.auth.getSession()
          if (!session) {
            const { data: refreshed } = await supabase.auth.refreshSession().catch(() => ({ data: { session: null } }))
            session = refreshed?.session || null
          }

          if (!session) {
            localStorage.removeItem('ce_admin_profile')
            localStorage.removeItem('ce_outlet_cinema')
            setUserProfile(null)
            setLoading(false)
            return
          }
          if (parsed && parsed.role !== 'SUPER_ADMIN' && parsed.cinema_id) {
            const { data: cinema } = await supabase
              .from('cinemas')
              .select('id, name, is_active, status')
              .eq('id', parsed.cinema_id)
              .maybeSingle()

            if (cinema && (cinema.is_active === false || cinema.status === 'INACTIVE')) {
              localStorage.removeItem('ce_admin_profile')
              localStorage.removeItem('ce_outlet_cinema')
              await supabase.auth.signOut().catch(() => {})
              setUserProfile(null)
              alert(`Notice: ${cinema.name || 'This outlet'} is currently in Service Mode. Access is disabled.`)
              setLoading(false)
              return
            }

            // Validate & sync cached staff profile against DB so renamed/updated/deleted staff cannot use stale UUIDs
            if (parsed.id) {
              const { data: freshProfile, error: profErr } = await supabase
                .from('profiles')
                .select('id, full_name, role, permissions, email, phone, cinema_id, employee_code, pin')
                .eq('id', parsed.id)
                .maybeSingle()

              if (!profErr) {
                const nameChanged =
                  freshProfile &&
                  parsed.full_name &&
                  freshProfile.full_name &&
                  parsed.full_name.trim() !== freshProfile.full_name.trim()
                const pinChanged =
                  freshProfile &&
                  parsed.pin &&
                  freshProfile.pin &&
                  String(parsed.pin).trim() !== String(freshProfile.pin).trim()
                const cinemaChanged =
                  freshProfile &&
                  parsed.cinema_id &&
                  freshProfile.cinema_id !== parsed.cinema_id

                if (!freshProfile || nameChanged || pinChanged || cinemaChanged) {
                  localStorage.removeItem('ce_admin_profile')
                  setUserProfile(null)
                  alert('Notice: Your staff profile or PIN was updated. Please sign in again with your PIN.')
                  setLoading(false)
                  return
                }

                parsed = {
                  ...parsed,
                  ...freshProfile,
                  cinema_name: cinema?.name || parsed.cinema_name
                }
                localStorage.setItem('ce_admin_profile', JSON.stringify(parsed))
              }
            }
          }
          setUserProfile(parsed)
        } catch (_) {}
      }
      setLoading(false)
    }

    checkSession()

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') {
        localStorage.removeItem('ce_admin_profile')
        localStorage.removeItem('ce_outlet_cinema')
        setUserProfile(null)
      }
    })

    return () => {
      subscription?.unsubscribe()
    }
  }, [])

  const handleLogin = (profile) => {
    localStorage.setItem('ce_admin_profile', JSON.stringify(profile))
    setUserProfile(profile)
  }

  // 1. Staff Lock: Closes current staff session, keeps outlet terminal logged in on PIN screen
  const handleLockStaff = () => {
    localStorage.removeItem('ce_admin_profile')
    setUserProfile(null)
  }

  // 2. Full Terminal Logout: Clears outlet terminal session and signs out Supabase auth
  const handleFullLogout = async () => {
    localStorage.removeItem('ce_admin_profile')
    localStorage.removeItem('ce_outlet_cinema')
    await supabase.auth.signOut().catch(() => {})
    setUserProfile(null)
  }

  // Realtime subscription: if active outlet is deactivated by Super Admin, log out immediately
  useEffect(() => {
    if (!userProfile || userProfile.role === 'SUPER_ADMIN' || !userProfile.cinema_id) return

    const channel = supabase
      .channel(`cinema_active_guard_${userProfile.cinema_id}`)
      .on(
        'postgres_changes',
        {
          event: 'UPDATE',
          schema: 'public',
          table: 'cinemas',
          filter: `id=eq.${userProfile.cinema_id}`
        },
        (payload) => {
          const updated = payload.new
          if (updated && (updated.is_active === false || updated.status === 'INACTIVE')) {
            alert(`Notice: Outlet (${updated.name || 'Current Outlet'}) has been switched to Service Mode. You have been logged out.`)
            handleFullLogout()
          }
        }
      )
      .subscribe()

    return () => {
      supabase.removeChannel(channel)
    }
  }, [userProfile?.cinema_id, userProfile?.role])

  // Realtime subscription: if logged-in staff profile is renamed, PIN-changed, or deleted while tab is open, lock to PIN screen
  useEffect(() => {
    if (!userProfile || userProfile.role === 'SUPER_ADMIN' || !userProfile.id) return

    const staffChannel = supabase
      .channel(`staff_profile_guard_${userProfile.id}`)
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'profiles',
          filter: `id=eq.${userProfile.id}`
        },
        (payload) => {
          if (payload.eventType === 'DELETE') {
            alert('Notice: Your staff access was removed. Please sign in with an active staff PIN.')
            handleLockStaff()
            return
          }
          const updated = payload.new
          if (!updated) return
          const nameChanged =
            userProfile.full_name &&
            updated.full_name &&
            String(userProfile.full_name).trim() !== String(updated.full_name).trim()
          const pinChanged =
            userProfile.pin &&
            updated.pin &&
            String(userProfile.pin).trim() !== String(updated.pin).trim()
          const cinemaChanged =
            userProfile.cinema_id &&
            updated.cinema_id !== userProfile.cinema_id

          if (nameChanged || pinChanged || cinemaChanged) {
            alert('Notice: Your staff profile or PIN was updated. Please sign in again with your PIN.')
            handleLockStaff()
          }
        }
      )
      .subscribe()

    return () => {
      supabase.removeChannel(staffChannel)
    }
  }, [userProfile?.id, userProfile?.role, userProfile?.full_name, userProfile?.pin, userProfile?.cinema_id])

  if (loading) {
    return (
      <div style={{ height: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg-dark)' }}>
        <div style={{ textAlign: 'center' }}>
          <div className="spinner" />
          <p style={{ color: 'var(--text-muted)', marginTop: 16, fontSize: 14 }}>Loading Love Cafe...</p>
        </div>
      </div>
    )
  }

  if (!userProfile) {
    return <Login onLogin={handleLogin} />
  }

  return (
    <AuthenticatedApp 
      user={userProfile} 
      onLogout={userProfile.role === 'SUPER_ADMIN' ? handleFullLogout : handleLockStaff} 
      onFullLogout={handleFullLogout}
      onSwitchStaff={handleLogin}
    />
  )
}

function AuthenticatedApp({ user, onLogout, onFullLogout, onSwitchStaff }) {
  // Set default tab based on role
  const defaultTab = user.role === 'SUPER_ADMIN' ? 'outlets' : 'dashboard'
  const currentTab = useTabRouting(defaultTab)

  return (
    <Layout user={user} onLogout={onLogout} onFullLogout={onFullLogout} currentTab={currentTab}>
      <TabRenderer role={user.role} user={user} currentTab={currentTab} onLogout={onLogout} onSwitchStaff={onSwitchStaff} />
    </Layout>
  )
}

function TabRenderer({ role, user, currentTab, onLogout, onSwitchStaff }) {
  if (role === 'SUPER_ADMIN') {
    switch (currentTab) {
      case 'orders':         return <Orders user={user} />
      case 'dashboard':      return <SuperAdminDashboard user={user} />
      case 'outlets':        return <OutletsManager user={user} />
      case 'staff':          return <StaffManager user={user} />
      case 'staff-bonuses':  return <StaffBonusDashboard user={user} />
      case 'health':         return <SystemHealth />
      default:               return <OutletsManager user={user} />
    }
  }

  if (role === 'OUTLET_MANAGER' || role === 'OUTLET_STAFF' || role === 'OUTLET_CHEF') {
    const p = user.permissions || ['orders', 'menu', 'outlet-pos', 'history', 'sales', 'combos', 'offers', 'inventory', 'kds-config'];
    
    if (currentTab === 'dashboard' && (p.includes('orders') || p.includes('outlet-pos'))) return <OutletManagerDashboard user={user} onSwitchStaff={onSwitchStaff} />;
    if (currentTab === 'live-orders' && (p.includes('orders') || p.includes('outlet-pos'))) return <OutletManagerDashboard user={user} onSwitchStaff={onSwitchStaff} />;
    if (currentTab === 'outlet-pos' && (p.includes('orders') || p.includes('outlet-pos'))) return <OutletPOS user={user} onLogout={onLogout} />;
    if (currentTab === 'sales' && p.includes('sales')) return <SalesDashboard user={user} />;
    if (currentTab === 'targets' && p.includes('targets')) return <TargetLeaderboard user={user} />;
    if (currentTab === 'history' && (p.includes('history') || p.includes('orders'))) return <OrderHistory user={user} />;
    if (currentTab === 'menu' && p.includes('menu')) return <MenuManager user={user} />;
    if (currentTab === 'combos' && (p.includes('combos') || p.includes('menu'))) return <ComboManager user={user} />;
    if (currentTab === 'offers' && (p.includes('offers') || p.includes('menu'))) return <OffersManager user={user} />;
    if (currentTab === 'inventory' && (p.includes('inventory') || p.includes('menu'))) return <InventoryManager user={user} />;
    if (currentTab === 'kds-config' && (p.includes('kds-config') || p.includes('menu'))) return <KDSConfig user={user} />;
    if (currentTab === 'addons' && (p.includes('addons') || p.includes('menu'))) return <AddonManager user={user} />;
    if (currentTab === 'health') return <SystemHealth />;

    // Fallbacks
    if (p.includes('orders') || p.includes('outlet-pos')) return <OutletManagerDashboard user={user} onSwitchStaff={onSwitchStaff} />;
    if (p.includes('sales')) return <SalesDashboard user={user} />;
    if (p.includes('history')) return <OrderHistory user={user} />;
    if (p.includes('menu')) return <MenuManager user={user} />;
    
    return (
      <div style={{ padding: 40, textAlign: 'center' }}>
        <h2 style={{ color: 'var(--primary-glow)' }}>No Modules Assigned</h2>
        <p style={{ color: 'var(--text-muted)' }}>Your account has no active module permissions. Please contact your Super Admin.</p>
      </div>
    )
  }

  return (
    <div style={{ padding: 40, textAlign: 'center' }}>
      <h2 style={{ color: 'var(--primary-glow)' }}>Access Denied</h2>
      <p style={{ color: 'var(--text-muted)' }}>Your role ({role}) does not have access to this portal.</p>
    </div>
  )
}

export default App
