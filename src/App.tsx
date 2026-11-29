import { lazy, Suspense, useEffect, useState } from "react";
import Navbar from "./components/Navbar";
import FlowErrorBoundary from "./components/FlowErrorBoundary";
import RouteErrorBoundary from "./components/RouteErrorBoundary";
import AppShell from "./components/AppShell";
import Hero from "./components/Hero";
import { Marquee, Footer } from "./components/Extras";
import Guarantees from "./components/Guarantees";
import ChatDemo from "./components/ChatDemo";
import ChannelsSection from "./components/ChannelsSection";
import Pricing from "./components/Pricing";
import FAQ from "./components/FAQ";

/* لوحة التحكم وحدة منفصلة — لا يتحمل زائر الصفحة الرئيسية حجمها */
const Dashboard = lazy(() => import("./pages/Dashboard"));
const Settings = lazy(() => import("./pages/Settings"));
const Widgets = lazy(() => import("./pages/Widgets"));
const FlowBuilder = lazy(() => import("./pages/FlowBuilder"));
const AdminPanel = lazy(() => import("./pages/AdminPanel"));
const AdminFlowProvisioning = lazy(() => import("./pages/AdminFlowProvisioning"));

export default function App() {
  const [route, setRoute] = useState(() => window.location.hash);

  useEffect(() => {
    const onHash = () => setRoute(window.location.hash);
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  /* معاينة مستقلة لمصمم التدفقات؛ لا تغيّر لوحة التحكم أو الدوال المنشورة. */
  if (route.startsWith("#/flows")) {
    /* محرر كامل الشاشة: Sidebar على سطح المكتب فقط؛ BottomNav مخفي كي لا يغطي لوحاته السفلية */
    return <AppShell hideBottomNav><FlowErrorBoundary><Suspense fallback={<div className="min-h-screen bg-night" />}><FlowBuilder /></Suspense></FlowErrorBoundary></AppShell>;
  }

  /* تفعيل التدفقات للعملاء (مشغّل فقط؛ الصلاحية في الخادم): #/admin/flow-provisioning */
  if (route.startsWith("#/admin/flow-provisioning")) {
    return <AppShell hideBottomNav><RouteErrorBoundary key="admin-flow-provisioning"><Suspense fallback={<div className="min-h-screen bg-night" />}><AdminFlowProvisioning /></Suspense></RouteErrorBoundary></AppShell>;
  }

  /* إدارة تجارية يدوية: #/admin — الصلاحية تُتحقق في الخادم؛ غير المشرفين يرون رسالة عدم صلاحية فقط. */
  if (route.startsWith("#/admin")) {
    return <AppShell hideBottomNav><RouteErrorBoundary key="admin"><Suspense fallback={<div className="min-h-screen bg-night" />}><AdminPanel /></Suspense></RouteErrorBoundary></AppShell>;
  }

  /* لوحة التحكم: #/dashboard */
  if (route.startsWith("#/dashboard")) {
    return (
      <AppShell>
        <RouteErrorBoundary key="dashboard">
          <Suspense fallback={<div className="min-h-screen bg-night" />}>
            <Dashboard />
          </Suspense>
        </RouteErrorBoundary>
      </AppShell>
    );
  }

  /* الإعدادات: #/settings (و#/profile كاسم بديل) */
  if (route.startsWith("#/settings") || route.startsWith("#/profile")) {
    return (
      <AppShell>
        <RouteErrorBoundary key="settings">
          <Suspense fallback={<div className="min-h-screen bg-night" />}>
            <Settings />
          </Suspense>
        </RouteErrorBoundary>
      </AppShell>
    );
  }

  /* صفحة Widgets: #/widgets */
  if (route.startsWith("#/widgets")) {
    return (
      <AppShell padBottom>
        <RouteErrorBoundary key="widgets">
          <Suspense fallback={<div className="min-h-screen bg-night" />}>
            <Widgets />
          </Suspense>
        </RouteErrorBoundary>
      </AppShell>
    );
  }

  return (
    <div className="relative min-h-screen bg-night text-bone font-body overflow-x-clip">
      {/* خلفية محيطية ثابتة */}
      <div className="fixed inset-0 -z-10 pointer-events-none" aria-hidden="true">
        <div className="absolute inset-0 bg-night" />
        <div className="absolute inset-0 bg-[radial-gradient(1100px_600px_at_80%_-10%,rgba(46,194,126,0.08),transparent_60%)]" />
        <div className="absolute inset-0 bg-[radial-gradient(900px_600px_at_-5%_60%,rgba(232,178,75,0.05),transparent_60%)]" />
      </div>

      {/* حبيبات */}
      <div className="noise-layer" aria-hidden="true" />

      <Navbar />

      <main>
        <Hero />
        <Marquee />
        <ChannelsSection />
        <Guarantees />
        <ChatDemo />
        <Pricing />
        <FAQ />
      </main>

      <Footer />
    </div>
  );
}
