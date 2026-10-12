export default function AuthLayout({ children }: LayoutProps<"/">) {
  return (
    <main className="flex flex-1 items-center justify-center px-6 py-16">
      <div className="w-full max-w-sm">
        <p className="mb-8 text-sm font-semibold tracking-tight">Job Agent</p>
        {children}
      </div>
    </main>
  );
}
