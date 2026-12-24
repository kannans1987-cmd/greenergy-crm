'use client'

import { useEffect, useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import Header from '@/components/staff/Header'
import { format } from 'date-fns'
import { User, Phone, Briefcase, Calendar, Shield, CheckCircle, AlertTriangle, Camera, Cake } from 'lucide-react'
import Avatar from '@/components/staff/Avatar'
import { setStaffPhoto, removeStaffPhoto, announceMyPhoto } from '@/lib/staff-photo'
import LanguageSwitch from '@/components/staff/LanguageSwitch'
import { useI18n } from '@/lib/i18n'
import { Languages } from 'lucide-react'

interface Profile {
  id: string
  full_name: string
  email: string
  phone: string | null
  designation: string | null
  department: string | null
  role: string
  status: string
  date_of_joining: string | null
  created_at: string
  avatar_url: string | null
  super_admin?: boolean
  intern?: boolean
}

export default function ProfilePage() {
  const supabase  = createClient()
  const { t, dfLocale } = useI18n()
  const [profile, setProfile] = useState<Profile | null>(null)
  const [loading, setLoading] = useState(true)

  // Password change form
  const [pwForm,    setPwForm]    = useState({ current: '', new: '', confirm: '' })
  const [pwMsg,     setPwMsg]     = useState('')
  const [pwMsgType, setPwMsgType] = useState<'success' | 'error'>('success')
  const [pwLoading, setPwLoading] = useState(false)
  const [showPw,    setShowPw]    = useState(false)

  // Profile edit
  const [editing,    setEditing]    = useState(false)
  const [editPhone,  setEditPhone]  = useState('')
  const [saveMsg,    setSaveMsg]    = useState('')
  const [saveLoading,setSaveLoading]= useState(false)

  // Date of birth (birthday_v1.sql): co-workers see only the day and month
  const [dob,      setDob]      = useState<string | null>(null)
  const [dobEdit,  setDobEdit]  = useState('')
  const [dobOpen,  setDobOpen]  = useState(false)
  const [dobMsg,   setDobMsg]   = useState('')
  const [dobBusy,  setDobBusy]  = useState(false)

  useEffect(() => {
    const load = async () => {
      const { data: { user } } = await supabase.auth.getUser()
      if (!user) return
      const { data } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', user.id).single()
      if (data) {
        setProfile(data as Profile)
        setEditPhone((data as Profile).phone ?? '')
      }
      const { data: b } = await supabase.from('staff_birthdays').select('date_of_birth').eq('employee_id', user.id).maybeSingle()
      const d = (b as { date_of_birth: string } | null)?.date_of_birth ?? null
      setDob(d); setDobEdit(d ?? '')
      setLoading(false)
    }
    load()
  }, [])

  // Photo
  const [photoBusy, setPhotoBusy] = useState(false)
  const [photoMsg,  setPhotoMsg]  = useState('')
  const onPhoto = async (file?: File | null) => {
    if (!file || !profile) return
    setPhotoBusy(true); setPhotoMsg('')
    try {
      const url = await setStaffPhoto(supabase, profile.id, file)
      setProfile(p => p ? { ...p, avatar_url: url } : p); announceMyPhoto(url)
      setPhotoMsg(`✅ ${t('Photo saved')}`)
    } catch (e: unknown) { setPhotoMsg('❌ ' + t(e instanceof Error ? e.message : 'Could not save the photo')) }
    finally { setPhotoBusy(false) }
  }
  const onRemovePhoto = async () => {
    if (!profile || !window.confirm(t('Remove your photo?'))) return
    setPhotoBusy(true); setPhotoMsg('')
    try { await removeStaffPhoto(supabase, profile.id); setProfile(p => p ? { ...p, avatar_url: null } : p); announceMyPhoto(null); setPhotoMsg(t('Photo removed')) }
    catch (e: unknown) { setPhotoMsg('❌ ' + t(e instanceof Error ? e.message : 'Failed')) }
    finally { setPhotoBusy(false) }
  }

  const handleSavePhone = async () => {
    if (!profile) return
    setSaveLoading(true)
    setSaveMsg('')
    const { error } = await supabase.from('profiles').update({ phone: editPhone || null }).eq('id', profile.id)
    if (error) {
      setSaveMsg(t('Failed to save:') + ' ' + t(error.message))
    } else {
      setProfile(prev => prev ? { ...prev, phone: editPhone || null } : prev)
      setSaveMsg(t('Profile updated successfully!'))
      setEditing(false)
    }
    setSaveLoading(false)
  }

  const handleSaveDob = async () => {
    if (!profile) return
    setDobBusy(true); setDobMsg('')
    const { error } = await supabase.rpc('set_birthday', { p_employee: profile.id, p_dob: dobEdit || null })
    if (error) setDobMsg('❌ ' + t(error.message.includes('set_birthday') ? 'Birthdays are not switched on yet. Please ask the CEO.' : error.message))
    else { setDob(dobEdit || null); setDobOpen(false); setDobMsg(dobEdit ? `✅ ${t('Saved. Your team will be reminded on your birthday.')}` : t('Removed')) }
    setDobBusy(false)
  }

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault()
    if (pwForm.new !== pwForm.confirm) {
      setPwMsg(t('New passwords do not match.'))
      setPwMsgType('error')
      return
    }
    if (pwForm.new.length < 8) {
      setPwMsg(t('New password must be at least 8 characters.'))
      setPwMsgType('error')
      return
    }
    setPwLoading(true)
    setPwMsg('')
    const { error } = await supabase.auth.updateUser({ password: pwForm.new })
    if (error) {
      setPwMsg(t(error.message))
      setPwMsgType('error')
    } else {
      setPwMsg(t('Password changed successfully!'))
      setPwMsgType('success')
      setPwForm({ current: '', new: '', confirm: '' })
    }
    setPwLoading(false)
  }

  const roleLabel: Record<string, string> = {
    admin:        'Administrator',
    task_manager: 'Task Manager',
    employee:     'Employee',
  }

  if (loading) return (
    <div className="flex items-center justify-center h-screen">
      <div className="w-8 h-8 border-2 border-green-500 border-t-transparent rounded-full animate-spin" />
    </div>
  )

  if (!profile) return null

  return (
    <div className="flex flex-col min-h-screen bg-slate-50">
      <Header title="My Profile" subtitle="Your account details and settings" />

      <div className="flex-1 p-4 sm:p-6 max-w-2xl mx-auto w-full space-y-5">

        {/* Profile Card */}
        <div className="bg-white rounded-xl border border-slate-100 shadow-sm overflow-hidden">
          {/* Cover / Avatar */}
          <div className="h-20 bg-gradient-to-r from-green-700 to-green-500" />
          <div className="px-5 pb-5">
            <div className="flex items-end gap-4 -mt-8 mb-4">
              <label className="relative cursor-pointer group shrink-0" title={t(profile.avatar_url ? 'Change photo' : 'Add your photo')}>
                <Avatar name={profile.full_name} url={profile.avatar_url} size={80} square className="border-4 border-white shadow-md" />
                <span className="absolute -bottom-1 -right-1 w-7 h-7 rounded-full bg-green-600 text-white flex items-center justify-center shadow group-hover:bg-green-700">
                  {photoBusy ? <span className="w-3.5 h-3.5 border-2 border-white/40 border-t-white rounded-full animate-spin" /> : <Camera size={14} />}
                </span>
                <input type="file" accept="image/*" className="sr-only" disabled={photoBusy}
                  onChange={e => { onPhoto(e.target.files?.[0]); e.target.value = '' }} aria-label={t('Choose your photo')} />
              </label>
              <div className="pb-1">
                <h2 className="text-lg font-bold text-slate-900">{profile.full_name}</h2>
                <p className="text-sm text-slate-500">{profile.designation ?? t('Staff Member')}</p>
              </div>
              <div className="ml-auto pb-1">
                <span className={`px-3 py-1 rounded-full text-xs font-semibold ${
                  profile.status === 'active' ? 'bg-green-100 text-green-700' : 'bg-slate-100 text-slate-600'
                }`}>
                  {t(profile.status)}
                </span>
              </div>
            </div>

            <div className="-mt-2 mb-4 text-xs text-slate-500 flex flex-wrap items-center gap-3">
              <span>{t(profile.avatar_url ? 'Tap the photo to change it.' : 'Tap the camera to add your photo (a clear face photo, like an ID card).')}</span>
              {profile.avatar_url && !photoBusy && <button onClick={onRemovePhoto} className="text-red-600 hover:underline">{t('Remove photo')}</button>}
              {photoMsg && <span className="text-slate-700">{photoMsg}</span>}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <InfoRow icon={User}     label={t('Full Name')}   value={profile.full_name} />
              <InfoRow icon={Shield}   label={t('Role')}        value={profile.role === 'admin' && profile.super_admin ? 'Super Admin' : profile.role === 'admin' ? 'CEO' : t(profile.intern ? 'Intern' : roleLabel[profile.role] ?? profile.role)} />
              <InfoRow icon={Briefcase}label={t('Department')}  value={profile.department ?? '—'} />
              <InfoRow icon={Briefcase}label={t('Designation')} value={profile.designation ?? '—'} />
              {profile.date_of_joining && (
                <InfoRow icon={Calendar} label={t('Date of Joining')}
                  value={format(new Date(profile.date_of_joining), 'dd MMMM yyyy', { locale: dfLocale })} />
              )}
              <InfoRow icon={Calendar} label={t('Member Since')}
                value={format(new Date(profile.created_at), 'MMM yyyy', { locale: dfLocale })} />
            </div>
          </div>
        </div>

        {/* Language (lib/i18n.tsx): saved on the account, so it follows you to every phone and computer */}
        <div className="bg-white rounded-xl border border-slate-100 shadow-sm p-5 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-semibold text-slate-900 text-sm flex items-center gap-2"><Languages size={16} className="text-green-600" /> {t('Language')}</h3>
            <p className="text-xs text-slate-500 mt-0.5">{t('The CRM’s menus and buttons in English or Tamil. What people type stays as it is.')}</p>
          </div>
          <LanguageSwitch />
        </div>

        {/* Contact info */}
        <div className="bg-white rounded-xl border border-slate-100 shadow-sm p-5">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-semibold text-slate-900 text-sm flex items-center gap-2">
              <Phone size={16} className="text-green-600" /> {t('Contact Information')}
            </h3>
            {!editing && (
              <button onClick={() => setEditing(true)}
                className="text-xs text-green-600 hover:text-green-700 font-semibold">
                {t('Edit')}
              </button>
            )}
          </div>

          <div className="space-y-3">
            <div>
              <label className="text-xs text-slate-500">{t('Email Address')}</label>
              <p className="text-sm text-slate-800 mt-0.5">{profile.email}</p>
              <p className="text-xs text-slate-400">{t('Email cannot be changed')}</p>
            </div>
            <div>
              <label className="text-xs text-slate-500">{t('Phone Number')}</label>
              {editing ? (
                <div className="mt-1 flex gap-2">
                  <input
                    type="tel" value={editPhone}
                    onChange={e => setEditPhone(e.target.value)}
                    placeholder="+91 99999 99999"
                    className="flex-1 px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-green-500"
                  />
                  <button onClick={handleSavePhone} disabled={saveLoading}
                    className="px-4 py-2 bg-green-600 text-white text-xs rounded-lg hover:bg-green-700 transition disabled:opacity-50">
                    {t(saveLoading ? 'Saving…' : 'Save')}
                  </button>
                  <button onClick={() => { setEditing(false); setEditPhone(profile.phone ?? '') }}
                    className="px-3 py-2 text-xs text-slate-500 hover:bg-slate-100 rounded-lg transition">
                    {t('Cancel')}
                  </button>
                </div>
              ) : (
                <p className="text-sm text-slate-800 mt-0.5">{profile.phone ?? '—'}</p>
              )}
              {saveMsg && (
                <p className="text-xs text-green-600 mt-1 flex items-center gap-1">
                  <CheckCircle size={12} /> {saveMsg}
                </p>
              )}
            </div>
            <div>
              <div className="flex items-center justify-between">
                <label className="text-xs text-slate-500 flex items-center gap-1"><Cake size={12} /> {t('Date of Birth')}</label>
                {!dobOpen && (
                  <button onClick={() => { setDobOpen(true); setDobEdit(dob ?? '') }} className="text-xs text-green-600 hover:text-green-700 font-semibold">
                    {t(dob ? 'Change' : 'Add')}
                  </button>)}
              </div>
              {dobOpen ? (
                <div className="mt-1 flex flex-wrap gap-2">
                  <input type="date" value={dobEdit} onChange={e => setDobEdit(e.target.value)} max={format(new Date(), 'yyyy-MM-dd')}
                    aria-label={t('Date of Birth')}
                    className="flex-1 min-w-[10rem] px-3 py-2 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-green-500" />
                  <button onClick={handleSaveDob} disabled={dobBusy}
                    className="px-4 py-2 bg-green-600 text-white text-xs rounded-lg hover:bg-green-700 transition disabled:opacity-50">
                    {t(dobBusy ? 'Saving…' : 'Save')}
                  </button>
                  <button onClick={() => setDobOpen(false)} className="px-3 py-2 text-xs text-slate-500 hover:bg-slate-100 rounded-lg transition">{t('Cancel')}</button>
                </div>
              ) : (
                <p className="text-sm text-slate-800 mt-0.5">{dob ? format(new Date(dob + 'T00:00:00'), 'dd MMMM yyyy', { locale: dfLocale }) : '—'}</p>
              )}
              <p className="text-xs text-slate-400">{t('Your co-workers see only the day and month, never the year.')}</p>
              {dobMsg && <p className="text-xs text-slate-700 mt-1">{dobMsg}</p>}
            </div>
          </div>
        </div>

        {/* Change Password */}
        <div className="bg-white rounded-xl border border-slate-100 shadow-sm p-5">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-semibold text-slate-900 text-sm flex items-center gap-2">
              <Shield size={16} className="text-green-600" /> {t('Change Password')}
            </h3>
            <button onClick={() => setShowPw(!showPw)}
              className="text-xs text-slate-500 hover:text-slate-700">
              {t(showPw ? 'Hide' : 'Show')}
            </button>
          </div>

          {showPw && (
            <form onSubmit={handleChangePassword} className="space-y-3">
              <div>
                <label className="text-xs text-slate-500 block mb-1">{t('New Password')}</label>
                <input
                  type="password" required value={pwForm.new} minLength={8}
                  onChange={e => setPwForm(p => ({ ...p, new: e.target.value }))}
                  placeholder={t('At least 8 characters')}
                  className="w-full px-4 py-2.5 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-green-500"
                />
              </div>
              <div>
                <label className="text-xs text-slate-500 block mb-1">{t('Confirm New Password')}</label>
                <input
                  type="password" required value={pwForm.confirm}
                  onChange={e => setPwForm(p => ({ ...p, confirm: e.target.value }))}
                  placeholder={t('Repeat new password')}
                  className="w-full px-4 py-2.5 border border-slate-200 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-green-500"
                />
              </div>

              {pwMsg && (
                <div className={`flex items-center gap-2 text-xs p-3 rounded-lg ${
                  pwMsgType === 'success' ? 'bg-green-50 text-green-700' : 'bg-red-50 text-red-600'
                }`}>
                  {pwMsgType === 'success' ? <CheckCircle size={13} /> : <AlertTriangle size={13} />}
                  {pwMsg}
                </div>
              )}

              <button type="submit" disabled={pwLoading}
                className="w-full py-2.5 bg-slate-800 text-white text-sm font-semibold rounded-lg hover:bg-slate-700 transition disabled:opacity-50">
                {t(pwLoading ? 'Updating…' : 'Update Password')}
              </button>
            </form>
          )}
        </div>

      </div>
    </div>
  )
}

function InfoRow({ icon: Icon, label, value }: { icon: React.ElementType; label: string; value: string }) {
  return (
    <div className="flex items-start gap-3">
      <div className="w-7 h-7 rounded-lg bg-green-50 flex items-center justify-center shrink-0 mt-0.5">
        <Icon size={13} className="text-green-600" />
      </div>
      <div>
        <p className="text-[10px] text-slate-400 uppercase tracking-wide">{label}</p>
        <p className="text-sm text-slate-800 font-medium">{value}</p>
      </div>
    </div>
  )
}
