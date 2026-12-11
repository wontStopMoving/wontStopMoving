import { PublicLayout } from '@/components/layout/public-layout';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  ShieldCheck,
  ShieldAlert,
  CheckCircle2,
  FileText,
  AlertCircle,
  Scale,
  KeyRound
} from 'lucide-react';
import Link from 'next/link';

export default function ProtectionPlansPage() {
  return (
    <PublicLayout>
      <div className="flex flex-col min-h-screen">
        {/* Hero Section */}
        <section className="bg-primary pt-40 pb-24 text-white relative overflow-hidden">
          <div className="container mx-auto px-4 relative z-10 text-center">
            <div className="inline-block bg-accent text-white px-4 py-1 rounded-full text-xs font-black mb-6 tracking-widest uppercase">
              Valuation & Coverage
            </div>
            <h1 className="text-5xl md:text-8xl font-black mb-6 uppercase tracking-tighter leading-tight">
              KNOW YOUR <span className="text-accent">COVERAGE</span>
            </h1>
            <p className="text-xl opacity-80 max-w-2xl mx-auto leading-relaxed">
              Wont Stop Moving is a marketplace, not a moving company. The provider who does your move is responsible for the work and for covering your belongings. Here is what to ask before you book.
            </p>
          </div>
          <div className="absolute inset-0 bg-[radial-gradient(circle_at_center,_var(--tw-gradient-stops))] from-accent/10 via-transparent to-transparent opacity-30" />
        </section>

        {/* Comparison Section */}
        <section className="py-24 bg-white">
          <div className="container mx-auto px-4">
            <div className="text-center mb-16">
              <h2 className="text-4xl font-black text-primary uppercase">TWO LEVELS OF VALUATION</h2>
              <div className="w-24 h-2 bg-accent mx-auto mt-4" />
              <p className="text-muted-foreground max-w-2xl mx-auto mt-6 leading-relaxed">
                Interstate movers must offer you both options under federal rules. For local moves, coverage depends on your state and your provider, and a labor-only booking may include none. Get your provider&apos;s terms in writing.
              </p>
            </div>

            <div className="grid md:grid-cols-2 gap-8 max-w-5xl mx-auto">
              {/* Released Value */}
              <Card className="border-none bg-gray-50 overflow-hidden group hover:shadow-xl transition-all">
                <div className="h-2 bg-gray-300" />
                <CardHeader className="p-8">
                  <div className="bg-gray-200 text-gray-600 p-3 rounded-xl w-fit mb-4">
                    <ShieldAlert className="h-8 w-8" />
                  </div>
                  <CardTitle className="text-3xl font-black text-primary uppercase">RELEASED VALUE</CardTitle>
                  <p className="text-muted-foreground font-bold">The basic, no-cost option</p>
                </CardHeader>
                <CardContent className="p-8 pt-0 space-y-6">
                  <p className="text-sm text-muted-foreground leading-relaxed">
                    The minimum an interstate mover must provide at no extra charge. It pays by weight, not by what an item is worth.
                  </p>
                  <ul className="space-y-4">
                    {[
                      "No more than 60 cents per pound, per article",
                      "A 10 lb laptop would be covered for about $6",
                      "You must choose it in writing on your paperwork",
                    ].map((item, i) => (
                      <li key={i} className="flex items-start gap-3 text-sm font-bold text-primary">
                        <CheckCircle2 className="h-5 w-5 text-gray-400 shrink-0" />
                        {item}
                      </li>
                    ))}
                  </ul>
                  <div className="p-4 bg-orange-50 rounded-xl border border-orange-100 flex gap-3">
                    <AlertCircle className="h-5 w-5 text-accent shrink-0" />
                    <p className="text-[10px] text-accent font-bold leading-tight uppercase">
                      Rarely enough for electronics, furniture or anything valuable.
                    </p>
                  </div>
                </CardContent>
              </Card>

              {/* Full Value Protection */}
              <Card className="border-none bg-primary text-white overflow-hidden shadow-2xl relative z-10">
                <div className="h-2 bg-accent" />
                <CardHeader className="p-8">
                  <div className="bg-accent text-white p-3 rounded-xl w-fit mb-4">
                    <ShieldCheck className="h-8 w-8" />
                  </div>
                  <CardTitle className="text-3xl font-black uppercase">FULL VALUE PROTECTION</CardTitle>
                  <p className="text-accent font-black tracking-widest text-xs uppercase">Priced by your mover</p>
                </CardHeader>
                <CardContent className="p-8 pt-0 space-y-6">
                  <p className="text-sm opacity-80 leading-relaxed">
                    If an item is lost or damaged, the mover repairs it, replaces it with a similar item, or pays its current market value. The price and any deductible are set by the mover and should be quoted before your move.
                  </p>
                  <ul className="space-y-4">
                    {[
                      "Covers replacement value, not weight",
                      "Ask about the cost and any deductible",
                      "List items worth over $100 per pound on your inventory",
                      "Confirm the choice in writing before moving day",
                    ].map((item, i) => (
                      <li key={i} className="flex items-start gap-3 text-sm font-bold">
                        <CheckCircle2 className="h-5 w-5 text-accent shrink-0" />
                        {item}
                      </li>
                    ))}
                  </ul>
                  <Button asChild className="w-full bg-accent hover:bg-accent/90 text-white rounded-xl h-12 font-bold uppercase tracking-widest text-xs">
                    <Link href="/quote">Request a Quote</Link>
                  </Button>
                </CardContent>
              </Card>
            </div>
          </div>
        </section>

        {/* What Wont Stop Moving does */}
        <section className="py-24 bg-gray-50">
          <div className="container mx-auto px-4">
            <div className="flex flex-col lg:flex-row items-center gap-16">
              <div className="lg:w-1/2 space-y-8">
                <h2 className="text-4xl font-black text-primary uppercase">WHAT WE <span className="text-accent">DO</span></h2>
                <p className="text-lg text-muted-foreground leading-relaxed">
                  We don&apos;t insure moves, but we help you choose a provider and keep your payment safe until the work is done.
                </p>
                <div className="grid sm:grid-cols-2 gap-6">
                  <div className="space-y-3">
                    <div className="bg-white p-3 rounded-xl shadow-sm w-fit text-accent">
                      <Scale className="h-6 w-6" />
                    </div>
                    <h4 className="font-black text-primary uppercase text-sm">Provider Profiles</h4>
                    <p className="text-xs text-muted-foreground">Profiles show who passed a background check and who has proof of insurance on file. Look up any interstate mover&apos;s USDOT record with <Link className="underline" href="/check-a-mover">Check a Mover</Link>.</p>
                  </div>
                  <div className="space-y-3">
                    <div className="bg-white p-3 rounded-xl shadow-sm w-fit text-accent">
                      <KeyRound className="h-6 w-6" />
                    </div>
                    <h4 className="font-black text-primary uppercase text-sm">Payment Code</h4>
                    <p className="text-xs text-muted-foreground">Your provider is paid only after you share your payment code or confirm the job is done in the app.</p>
                  </div>
                </div>
              </div>
              <div className="lg:w-1/2 bg-white p-8 md:p-12 rounded-3xl shadow-xl border border-gray-100">
                <h3 className="text-2xl font-black text-primary uppercase mb-6 flex items-center gap-2">
                  <FileText className="h-6 w-6 text-accent" />
                  IF SOMETHING IS DAMAGED
                </h3>
                <div className="space-y-8">
                  {[
                    { step: "01", title: "Document", desc: "Photograph valuable items before the move and check the inventory at delivery. Note any damage before you sign." },
                    { step: "02", title: "Hold Payment", desc: "Don't share your payment code yet. Report the problem from your move page or contact support." },
                    { step: "03", title: "File a Claim", desc: "File a written claim with your provider. Interstate movers must accept claims for nine months after delivery." }
                  ].map((item, i) => (
                    <div key={i} className="flex gap-6">
                      <div className="text-3xl font-black text-accent opacity-20">{item.step}</div>
                      <div>
                        <h4 className="font-bold text-primary uppercase text-sm mb-1">{item.title}</h4>
                        <p className="text-xs text-muted-foreground leading-relaxed">{item.desc}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* CTA */}
        <section className="py-24 bg-accent text-white">
          <div className="container mx-auto px-4 text-center space-y-8">
            <ShieldCheck className="h-16 w-16 mx-auto" />
            <h2 className="text-4xl md:text-6xl font-black uppercase tracking-tighter">BOOK WITH CONFIDENCE</h2>
            <p className="text-xl max-w-2xl mx-auto opacity-90">
              Compare provider profiles, ask about coverage, and book when you&apos;re ready.
            </p>
            <div className="flex flex-col sm:flex-row justify-center gap-4">
              <Button asChild size="lg" className="bg-primary hover:bg-primary/90 text-white rounded-full px-12 h-16 text-xl font-bold shadow-2xl uppercase">
                <Link href="/book">Find a Provider</Link>
              </Button>
              <Button asChild size="lg" className="bg-secondary hover:bg-secondary/90 text-white rounded-full px-12 h-16 text-xl font-bold uppercase shadow-xl">
                <Link href="/contact">Contact Support</Link>
              </Button>
            </div>
          </div>
        </section>
      </div>
    </PublicLayout>
  );
}
