'use strict';
// Only public project settings belong here. No service key or admin credentials.
window.teamQR = Object.freeze({
  url: 'https://fegycytdrzgnrzufsvaz.supabase.co',
  publishableKey: 'sb_publishable_YNz9gwlvuOPnRwqNOqyqmQ_DyfwLOjo',
  client(publicPage = false) {
    if (!window.supabase) throw Error('تعذّر تحميل مكتبة الاتصال. حدّث الصفحة أو راجع ملفات الموقع.');
    return window.supabase.createClient(this.url, this.publishableKey, {
      auth: {
        persistSession: !publicPage,
        autoRefreshToken: !publicPage,
        detectSessionInUrl: false,
        ...(publicPage
          ? {
              storageKey: 'teamqr-public',
              storage: {
                getItem: () => null,
                setItem() {},
                removeItem() {},
              },
            }
          : {}),
      },
    });
  },
  async rows(db, table, columns, order, restaurant) {
    const out = [];
    for (;;) {
      let query = db.from(table).select(columns).order(order, { ascending: true });
      if (restaurant) query = query.eq('restaurant_id', restaurant);
      if (order !== 'id') query = query.order('id', { ascending: true });
      const { data, error } = await query.range(out.length, out.length + 499);
      if (error) throw error;
      if (!data?.length) return out;
      out.push(...data);
    }
  },
  digits(text) {
    return String(text).replace(/[٠-٩۰-۹]/g, (c) => String(c.charCodeAt(0) & 15));
  },
  message(error) {
    if (['PGRST202', '42883', '42P01'].includes(error?.code))
      return 'تحديث قاعدة البيانات غير مكتمل. راجع ملف setup.sql.';
    if (['42501', 'PGRST301', 'PGRST303'].includes(error?.code))
      return 'لا تتوفر صلاحية لهذا الإجراء. سجّل الدخول مجددًا.';
    if (error?.code === 'invalid_credentials') return 'تحقق من البريد الإلكتروني وكلمة المرور.';
    if (error?.name === 'SecurityError') return 'اسمح بحفظ البيانات في المتصفح ثم أعد المحاولة.';
    if (/fetch|network|timeout/i.test(error?.message || ''))
      return 'تعذّر الاتصال. تحقّق من الشبكة ثم أعد المحاولة.';
    return error?.message || String(error);
  },
});
