import { QuoteForm } from "@/components/forms/quote-form";
import { PublicLayout } from "@/components/layout/public-layout";

export default async function QuotePage({ searchParams }: { searchParams: Promise<{ providerId?: string; size?: string }> }) {
  const params = await searchParams;
  const providerId = params.providerId;
  
  return (
    <PublicLayout>
      <div className="min-h-screen bg-gray-50 pt-32 pb-20">
        <div className="container mx-auto px-4">
          <div className="max-w-2xl mx-auto">
            <div className="mb-12 text-center">
              <h1 className="mb-4 text-3xl font-black uppercase text-primary sm:text-4xl md:text-5xl">
                Get Your <span className="block text-orange-800 sm:inline">Free Quote</span>
              </h1>
              <p className="text-lg text-muted-foreground">Tell us about your move for a tailored estimate.</p>
            </div>
            <QuoteForm providerId={providerId} initialSize={params.size} />
          </div>
        </div>
      </div>
    </PublicLayout>
  );
}
