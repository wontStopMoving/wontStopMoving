'use client';
import { useState, useEffect, useRef } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import * as z from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { 
  Truck, 
  MapPin, 
  Package, 
  User, 
  ChevronRight, 
  ChevronLeft, 
  Check, 
  Sparkles,
  ShieldCheck,
  Trash2,
  Wrench,
  Warehouse,
  Zap,
  GraduationCap,
  Shield,
  Lock,
  Loader2,
  Music, HeartHandshake } from "lucide-react";
import { useFirestore, useUser, useAuth } from "@/firebase";
import { collection, serverTimestamp, doc, setDoc, addDoc, getDoc } from "firebase/firestore";
import { createUserWithEmailAndPassword, signInWithEmailAndPassword } from "firebase/auth";
import { sendSignupVerification } from '@/lib/email-verification';
import { useToast } from "@/hooks/use-toast";
import { FinancingNote } from '@/components/dashboard/financing-note';
import { calculateMoveTotal, MILEAGE, MOVE_TIERS, type MoveTier } from "@/lib/pricing";
import Link from "next/link";
import { TermsAcceptance } from '@/components/legal/terms-acceptance';
import { termsAcceptance, TERMS_VERSION } from '@/lib/terms';
import { TermsConfirmation } from '@/components/legal/terms-confirmation';
import { ApiError, apiFetch } from '@/lib/api-client';
import { ZipHint } from '@/components/forms/zip-hint';
import { readLeadSource } from '@/components/analytics/attribution-capture';
import { SmsConsent } from './sms-consent';
import { normalizeSmsPhone, SMS_DISCLOSURE_VERSION } from '@/lib/sms-consent';

const NO_DISTANCE = "We don’t know the distance between these ZIP codes, so this estimate has no mileage in it. We’ll confirm your price with you before you book.";
/** "75201" for "75201-1234", as the server reads it. */
const zip5 = (value?: string) => /^\d{5}/.exec((value || "").trim())?.[0] || "";

const formSchema = z.object({
  pickupZip: z.string().min(5, "Invalid Zip"),
  dropoffZip: z.string().min(5, "Invalid Zip"),
  moveDate: z.string().min(1, "Select a date"),
  moveSize: z.string().min(1, "Select move size"),
  specialItems: z.string().optional(),
  pickupAccess: z.string().trim().max(240).optional(),
  dropoffAccess: z.string().trim().max(240).optional(),
  additionalStops: z.string().trim().max(600).optional(),
  // Add-ons
  packingService: z.boolean().default(false),
  cratingService: z.boolean().default(false),
  cleaningService: z.boolean().default(false),
  junkRemoval: z.boolean().default(false),
  assemblyService: z.boolean().default(false),
  storageService: z.boolean().default(false),
  expressMoving: z.boolean().default(false),
  pianoMoving: z.boolean().default(false),
  // Discounts
  isStudent: z.boolean().default(false),
  isMilitary: z.boolean().default(false),
  isSenior: z.boolean().default(false),
  // Service tier (#144)
  tier: z.enum(["saver", "standard", "premium"]).default("standard"),
  // Contact
  name: z.string().min(2, "Name required"),
  email: z.string().email("Invalid email"),
  // Full contact details and street addresses are required (#125).
  phone: z.string().refine(v => { const d = v.replace(/\D/g, ""); return d.length === 10 || (d.length === 11 && d.startsWith("1")); }, "Enter a 10-digit phone number"),
  pickupAddress: z.string().trim().min(6, "Enter the pickup street address").regex(/\d/, "Include the street number"),
  dropoffAddress: z.string().trim().min(6, "Enter the drop-off street address").regex(/\d/, "Include the street number"),
  password: z.string().min(8, "Password must be 8+ characters").optional(),
});

type FormValues = z.infer<typeof formSchema>;

const QUOTE_SIZES = ['studio', '2br', '3br', '4br+', 'commercial'];

export function QuoteForm({ providerId, initialSize }: { providerId?: string; initialSize?: string }) {
  const [step, setStep] = useState(1);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [smsConsent, setSmsConsent] = useState(false);
  const [savedQuoteId, setSavedQuoteId] = useState<string | null>(null);
  const [confirmingPayment, setConfirmingPayment] = useState(false);
  const [startingCheckout, setStartingCheckout] = useState(false);
  const [discountNotice, setDiscountNotice] = useState(false);
  const totalSteps = 5;

  // Steps differ in length, so the page could stay scrolled past the start of the next one.
  const card = useRef<HTMLDivElement>(null), shownStep = useRef(step);
  useEffect(() => {
    if (shownStep.current === step) return;
    shownStep.current = step;
    if (card.current && card.current.getBoundingClientRect().top < 0) card.current.scrollIntoView();
  }, [step]);
  const firestore = useFirestore();
  const auth = useAuth();
  const { user, isUserLoading } = useUser();
  const { toast } = useToast();

  const { register, handleSubmit, setValue, watch, trigger, formState: { errors } } = useForm<z.input<typeof formSchema>, unknown, FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      moveSize: initialSize && QUOTE_SIZES.includes(initialSize) ? initialSize : "studio",
      tier: "standard",
      packingService: false,
      cratingService: false,
      cleaningService: false,
      junkRemoval: false,
      assemblyService: false,
      storageService: false,
      expressMoving: false,
      pianoMoving: false,
      isStudent: false,
      isMilitary: false,
      isSenior: false,
    }
  });

  const selectedAddOnKeys = [
    watch("packingService") && "packing",
    watch("cratingService") && "crating",
    watch("cleaningService") && "cleaning",
    watch("junkRemoval") && "junkRemoval",
    watch("assemblyService") && "assembly",
    watch("storageService") && "storage",
    watch("pianoMoving") && "piano",
  ].filter(Boolean) as string[];

  // Road-mile estimate between the two ZIP codes (free ZIP coordinates; see /api/distance).
  const [distance, setDistance] = useState<{ miles: number | null; fee?: number; longDistance?: boolean } | null>(null);
  const pickupZipValue = zip5(watch("pickupZip")), dropoffZipValue = zip5(watch("dropoffZip"));
  useEffect(() => {
    if (!pickupZipValue || !dropoffZipValue) { setDistance(null); return; }
    let cancelled = false;
    fetch(`/api/distance?from=${pickupZipValue}&to=${dropoffZipValue}`).then(r => r.json()).then(d => { if (!cancelled) setDistance(d); }).catch(() => {});
    return () => { cancelled = true; };
  }, [pickupZipValue, dropoffZipValue]);

  const priceFor = (tier: MoveTier) => calculateMoveTotal(watch("moveSize") || "studio", selectedAddOnKeys, {
    tier,
    isStudent: !!watch("isStudent"),
    isMilitary: !!watch("isMilitary"),
    isSenior: !!watch("isSenior"),
    isExpress: !!watch("expressMoving"),
    miles: distance?.miles ?? null,
  });
  const selectedTier: MoveTier = watch("tier") || "standard";
  const estimatedTotal = priceFor(selectedTier);

  // Pre-fill fields if user is logged in
  useEffect(() => {
    if (user && !isUserLoading) {
      const fetchProfile = async () => {
        const docRef = doc(firestore, "users", user.uid);
        const docSnap = await getDoc(docRef);
        if (docSnap.exists()) {
          const data = docSnap.data();
          setValue("name", data.name || "");
          setValue("email", data.email || "");
          setValue("phone", data.phone || "");
        }
      };
      fetchProfile();
    }
  }, [user, isUserLoading, setValue, firestore]);

  const onSubmit = async (data: FormValues) => {
    if (smsConsent && !normalizeSmsPhone(data.phone)) { toast({variant:'destructive',title:'Check your mobile number',description:'Enter a valid number or leave SMS unchecked to continue.'}); return; }
    if (!termsAccepted) {
      toast({ variant: 'destructive', title: 'Accept the Terms of Service', description: 'Review the terms and check the agreement box before submitting your request.' });
      return;
    }
    setIsSubmitting(true);
    let currentUserId = user?.uid;

    try {
      // 1. Handle Account Creation if not logged in
      if (!currentUserId) {
        if (!data.password) {
          toast({
            variant: "destructive",
            title: "Password Required",
            description: "Please provide a password to secure your account and track your quote.",
          });
          setIsSubmitting(false);
          return;
        }

        try {
          const userCredential = await createUserWithEmailAndPassword(auth, data.email, data.password);
          const newUser = userCredential.user;
          currentUserId = newUser.uid;

          // Create the user profile in Firestore
          await setDoc(doc(firestore, "users", currentUserId), {
            id: currentUserId,
            email: data.email,
            name: data.name,
            phone: data.phone,
            role: 'customer',
            state: "New",
            createdAt: serverTimestamp(),
            termsAcceptance: termsAcceptance(currentUserId, 'signup', serverTimestamp()),
          });
          const verificationSent = await sendSignupVerification(newUser);
          toast({ title: 'Account created', description: verificationSent
            ? 'Check your inbox to verify your email. Your quote will be saved next.'
            : 'You can resend the verification email from your dashboard.' });
        } catch (authErr: any) {
          if (authErr.code === "auth/email-already-in-use") {
            const signInCred = await signInWithEmailAndPassword(auth, data.email, data.password);
            currentUserId = signInCred.user.uid;
          } else {
            throw authErr;
          }
        }
      }

      // 2. Save the Quote
      const quotesRef = collection(firestore, 'quotes');
      const savedQuote = await addDoc(quotesRef, {
        name: data.name,
        email: data.email,
        phone: data.phone,
        pickupZip: data.pickupZip,
        dropoffZip: data.dropoffZip,
        pickupAddress: `${data.pickupAddress.trim()}, ${data.pickupZip}`,
        dropoffAddress: `${data.dropoffAddress.trim()}, ${data.dropoffZip}`,
        moveDate: data.moveDate,
        moveSize: data.moveSize,
        specialItems: data.specialItems || "",
        estimatedTotal,
        estimatedMiles: distance?.miles ?? null,
        tier: data.tier,
        customerId: currentUserId,
        preferredProviderId: providerId || null,
        // Where this customer came from (ads, search, referral link) for marketing reports.
        ...(() => { const source = readLeadSource(); return source ? { leadSource: source, ...(source.refCode ? { referralCode: source.refCode } : {}) } : {}; })(),
        status: 'new',
        termsAcceptance: termsAcceptance(currentUserId!, 'quote', serverTimestamp()),
        createdAt: serverTimestamp(),
        details: JSON.stringify({
          pickupZip: data.pickupZip,
          dropoffZip: data.dropoffZip,
          moveDate: data.moveDate,
          moveSize: data.moveSize,
          specialItems: data.specialItems,
          pickupAccess: data.pickupAccess,
          dropoffAccess: data.dropoffAccess,
          additionalStops: data.additionalStops,
          isStudent: data.isStudent,
          isMilitary: data.isMilitary,
          isSenior: data.isSenior,
          tier: data.tier,
          estimatedTotal,
          addOns: {
            packing: data.packingService,
            crating: data.cratingService,
            cleaning: data.cleaningService,
            junkRemoval: data.junkRemoval,
            assembly: data.assemblyService,
            storage: data.storageService,
            express: data.expressMoving,
            piano: data.pianoMoving
          }
        })
      });

      setSavedQuoteId(savedQuote.id);
      // Instant estimate email to the customer and a lead alert to the team.
      await apiFetch(auth, "/api/leads/new", { quoteId: savedQuote.id, smsConsent, smsDisclosureVersion: SMS_DISCLOSURE_VERSION, smsSourcePage: window.location.pathname }).catch(() => {
        toast({title:'Quote saved',description:'Text preference could not be saved. Manage it in your profile. Your quote is still available.'});
      });
      setStep(6); // Success step
    } catch (error: any) {
      console.error("Quote submission failed:", error?.code || 'unknown');
      toast({
        variant: "destructive",
        title: "Submission Failed",
        description: error.message || "An error occurred while processing your request.",
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const nextStep = async () => {
    let fieldsToValidate: (keyof FormValues)[] = [];
    if (step === 1) {
      fieldsToValidate = ["pickupZip", "dropoffZip", "moveDate"];
    } else if (step === 2) {
      fieldsToValidate = ["moveSize"];
    } else if (step === 4) {
      fieldsToValidate = ["name", "phone", "email", "pickupAddress", "dropoffAddress", "pickupAccess", "dropoffAccess", "additionalStops"];
      if (!user) fieldsToValidate.push("password");
    }

    if (fieldsToValidate.length > 0) {
      const isValid = await trigger(fieldsToValidate);
      if (!isValid) return;
    }

    setStep(prev => Math.min(prev + 1, totalSteps));
  };
  const prevStep = () => setStep(prev => Math.max(prev - 1, 1));

  const progress = (step / totalSteps) * 100;

  const addOns = [
    { id: "packingService", label: "White-Glove Packing", icon: Package, desc: "We wrap and box everything for you." },
    { id: "cratingService", label: "Specialty Crating", icon: ShieldCheck, desc: "Custom wood crates for high-value items." },
    { id: "cleaningService", label: "Move-In/Out Cleaning", icon: Sparkles, desc: "Deep cleaning for old or new home." },
    { id: "junkRemoval", label: "Junk Removal", icon: Trash2, desc: "Dispose of unwanted items before moving." },
    { id: "assemblyService", label: "Furniture Assembly", icon: Wrench, desc: "TV mounting & furniture setup." },
    { id: "storageService", label: "Vaulted Storage", icon: Warehouse, desc: "Secure, climate-controlled storage." },
    { id: "pianoMoving", label: "Piano Moving", icon: Music, desc: "Specialized handling for instruments." },
    { id: "expressMoving", label: "Express Moving", icon: Zap, desc: "Guaranteed fast delivery dates (25% fee)." },
  ];

  // Book and pay for the quote right away, using the same server-priced
  // checkout as the dashboard. The server recalculates the total.
  const startCheckout = async (acceptFullPrice: boolean) => {
    if (!savedQuoteId) return;
    setStartingCheckout(true);
    try {
      const { url } = await apiFetch<{ url: string }>(auth, "/api/stripe/quote-checkout", { quoteId: savedQuoteId, termsAccepted: true, termsVersion: TERMS_VERSION, useCredit: true, acceptFullPrice });
      window.location.assign(url);
    } catch (error) {
      if (error instanceof ApiError && error.code === "discount_unverified") setDiscountNotice(true);
      else toast({ variant: "destructive", title: "Couldn't start payment", description: error instanceof Error ? error.message : "Please try again." });
      setStartingCheckout(false);
      setConfirmingPayment(false);
    }
  };

  if (step === 6) {
    return (
      <Card ref={card} className="border-none shadow-2xl bg-white p-12 text-center animate-fade-in scroll-mt-28">
        <div className="w-20 h-20 bg-green-100 text-green-600 rounded-full flex items-center justify-center mx-auto mb-6">
          <Check className="h-10 w-10" />
        </div>
        <h2 className="text-3xl font-black text-primary mb-2 uppercase tracking-tighter">Estimate Ready!</h2>
        <div className="my-6 inline-block bg-primary/5 border border-primary/10 rounded-2xl px-8 py-4">
          <p className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">Instant Estimated Total</p>
          <p className="text-4xl font-black text-accent mt-1">${estimatedTotal.toLocaleString()}</p>
          <FinancingNote total={estimatedTotal} className="mt-2 justify-center" />
        </div>
        <p className="text-muted-foreground mb-8 text-balance">
          Thank you, {watch("name")}! {user ? "Your quote has been added to your account." : "We've created your secure account and saved your quote."}{" "}
          {distance?.miles ? "Book and pay now to lock in your move, or review it later from your dashboard. Your mover is paid only after you confirm the job is done." : NO_DISTANCE}
        </p>
        {discountNotice && <p role="status" className="mb-4 text-sm">
          Verify your selected discount to keep 5% off, or continue at full price.
        </p>}
        <div className="flex flex-wrap justify-center gap-4">
          {discountNotice && <Button asChild variant="outline"><Link href="/dashboard/customer/discounts">Verify discount</Link></Button>}
          {savedQuoteId && !!distance?.miles && (
            <Button type="button" onClick={() => setConfirmingPayment(true)} disabled={startingCheckout} className="bg-accent hover:bg-accent/90 text-white rounded-full px-10 h-12 font-bold uppercase tracking-widest text-xs">
              {startingCheckout ? "Opening secure checkout…" : discountNotice ? "Continue at full price" : `Book & Pay Now · $${estimatedTotal.toLocaleString()}`}
            </Button>
          )}
          <Button asChild className="bg-primary rounded-full px-10 h-12 font-bold uppercase tracking-widest text-xs">
            <Link href="/dashboard/customer/quotes">Review & Book Later</Link>
          </Button>
          <Button asChild variant="outline" className="rounded-full px-8 h-12 font-bold uppercase tracking-widest text-xs">
            <Link href="/dashboard/customer">Go to My Dashboard</Link>
          </Button>
        </div>
        <TermsConfirmation open={confirmingPayment} title="Review terms before payment" description="Accept the Terms of Service to book this quote. Payment is collected securely at Stripe checkout." confirmLabel="Continue to payment" busy={startingCheckout} onConfirm={() => { void startCheckout(discountNotice); }} onCancel={() => setConfirmingPayment(false)} />
      </Card>
    );
  }

  return (
    <Card ref={card} className="border-none shadow-2xl bg-white overflow-hidden scroll-mt-28">
      <div className="h-2 bg-gray-100">
        <div className="h-full bg-accent transition-all duration-500" style={{ width: `${progress}%` }} />
      </div>
      <CardContent className="p-8 md:p-12">
        <form method="post" onSubmit={handleSubmit(onSubmit)}>
          {/* Step 1: Logistics */}
          {step === 1 && (
            <div className="space-y-6">
              <div className="flex items-center gap-3 mb-8">
                <div className="bg-primary/10 p-2 rounded-lg text-primary"><MapPin className="h-5 w-5" /></div>
                <h2 className="text-xl font-bold">Where are you moving?</h2>
              </div>
              <div className="grid md:grid-cols-2 gap-6">
                <div className="space-y-2">
                  <Label htmlFor="pickupZip">Pickup Zip Code</Label>
                  <Input id="pickupZip" {...register("pickupZip")} placeholder="e.g. 75201" className="h-12" />
                  {errors.pickupZip && <p className="text-xs text-destructive font-bold">{errors.pickupZip.message}</p>}
                  <ZipHint value={watch("pickupZip")} />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="dropoffZip">Dropoff Zip Code</Label>
                  <Input id="dropoffZip" {...register("dropoffZip")} placeholder="e.g. 10001" className="h-12" />
                  {errors.dropoffZip && <p className="text-xs text-destructive font-bold">{errors.dropoffZip.message}</p>}
                  <ZipHint value={watch("dropoffZip")} />
                </div>
              </div>
              <div className="space-y-2">
                <Label htmlFor="moveDate">Move Date</Label>
                <Input id="moveDate" type="date" {...register("moveDate")} className="h-12" />
                {errors.moveDate && <p className="text-xs text-destructive font-bold">{errors.moveDate.message}</p>}
              </div>
            </div>
          )}

          {/* Step 2: Size */}
          {step === 2 && (
            <div className="space-y-6 animate-fade-in">
              <div className="flex items-center gap-3 mb-8">
                <div className="bg-primary/10 p-2 rounded-lg text-primary"><Truck className="h-5 w-5" /></div>
                <h2 className="text-xl font-bold">What are we moving?</h2>
              </div>
              <div className="space-y-2">
                <Label>Home Size</Label>
                <Select onValueChange={(val) => setValue("moveSize", val)} defaultValue={watch("moveSize")}>
                  <SelectTrigger className="h-12">
                    <SelectValue placeholder="Select home size" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="studio">Studio / 1-Bedroom</SelectItem>
                    <SelectItem value="2br">2 Bedroom Home</SelectItem>
                    <SelectItem value="3br">3+ Bedroom Home</SelectItem>
                    <SelectItem value="4br+">4+ Bedroom Home</SelectItem>
                    <SelectItem value="commercial">Commercial/Office</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-2">
                <Label htmlFor="specialItems">Inventory and special items (optional)</Label>
                <Textarea 
                  id="specialItems" 
                  {...register("specialItems")} 
                  placeholder="For example, a sofa, two beds, 20 boxes, and a piano"
                  className="min-h-[120px] border-gray-200"
                />
              </div>
            </div>
          )}

          {/* Step 3: Add-ons */}
          {step === 3 && (
            <div className="space-y-6 animate-fade-in">
              <div className="flex items-center gap-3 mb-4">
                <div className="bg-accent/10 p-2 rounded-lg text-accent"><Sparkles className="h-5 w-5" /></div>
                <h2 className="text-xl font-bold">Premium Add-ons</h2>
              </div>
              <p className="text-sm text-muted-foreground mb-6">Select additional services to make your move completely stress-free.</p>
              
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {addOns.map((addon) => {
                  const isChecked = watch(addon.id as any);
                  return (
                    <div 
                      key={addon.id} 
                      className={`flex items-start gap-3 p-4 rounded-2xl border transition-all ${isChecked ? 'bg-accent/5 border-accent shadow-sm' : 'bg-white border-gray-100 hover:border-gray-200'}`}
                    >
                      <div className="pt-0.5">
                        <Checkbox 
                          id={addon.id} 
                          checked={isChecked} 
                          onCheckedChange={(val) => setValue(addon.id as any, val === true)} 
                        />
                      </div>
                      <div className="flex-1">
                        <Label htmlFor={addon.id} className="cursor-pointer space-y-1 block">
                          <div className="flex items-center gap-2">
                            <addon.icon className={`h-4 w-4 ${isChecked ? 'text-accent' : 'text-muted-foreground'}`} />
                            <span className="font-bold text-sm">{addon.label}</span>
                          </div>
                          <p className="text-[10px] text-muted-foreground leading-tight">{addon.desc}</p>
                        </Label>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Step 4: Contact & Account */}
          {step === 4 && (
            <div className="space-y-6 animate-fade-in">
              <div className="flex items-center gap-3 mb-8">
                <div className="bg-primary/10 p-2 rounded-lg text-primary"><User className="h-5 w-5" /></div>
                <h2 className="text-xl font-bold">Who should we contact?</h2>
              </div>
              
              <div className="grid md:grid-cols-2 gap-6">
                <div className="space-y-2">
                  <Label htmlFor="name">Full Name</Label>
                  <Input id="name" {...register("name")} placeholder="John Doe" className="h-12" />
                  {errors.name && <p className="text-xs text-destructive font-bold">{errors.name.message}</p>}
                </div>
                <div className="space-y-2">
                  <Label htmlFor="phone">Phone Number</Label>
                  <Input id="phone" type="tel" {...register("phone")} placeholder="(555) 000-0000" className="h-12" />
                  {errors.phone && <p className="text-xs text-destructive font-bold">{errors.phone.message}</p>}
                </div>
              </div>

              <div className="space-y-2">
                <Label htmlFor="email">Email Address</Label>
                <Input id="email" type="email" {...register("email")} placeholder="john@example.com" className="h-12" />
                {errors.email && <p className="text-xs text-destructive font-bold">{errors.email.message}</p>}
              </div>

              <div className="grid md:grid-cols-2 gap-6">
                <div className="space-y-2">
                  <Label htmlFor="pickupAddress">Pickup street address</Label>
                  <Input id="pickupAddress" autoComplete="street-address" {...register("pickupAddress")} placeholder={`123 Main St, Apt 4 (${watch("pickupZip") || "ZIP"})`} className="h-12" />
                  {errors.pickupAddress && <p className="text-xs text-destructive font-bold">{errors.pickupAddress.message}</p>}
                  <Label htmlFor="pickupAccess">Pickup stairs or elevator (optional)</Label>
                  <Input id="pickupAccess" {...register("pickupAccess")} maxLength={240} placeholder="For example, ground floor" />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="dropoffAddress">Drop-off street address</Label>
                  <Input id="dropoffAddress" {...register("dropoffAddress")} placeholder={`456 Oak Ave (${watch("dropoffZip") || "ZIP"})`} className="h-12" />
                  {errors.dropoffAddress && <p className="text-xs text-destructive font-bold">{errors.dropoffAddress.message}</p>}
                  <Label htmlFor="dropoffAccess">Drop-off stairs or elevator (optional)</Label>
                  <Input id="dropoffAccess" {...register("dropoffAccess")} maxLength={240} placeholder="For example, two flights of stairs" />
                </div>
              </div>

              <div className="space-y-2">
                <Label htmlFor="additionalStops">Additional stops (optional)</Label>
                <Textarea id="additionalStops" {...register("additionalStops")} maxLength={600} rows={3} placeholder="List stops in order, one address per line" />
              </div>

              {!user && (
                <div className="pt-6 border-t border-gray-100 space-y-4">
                  <div className="flex items-center gap-2 text-accent">
                    <Lock className="h-4 w-4" />
                    <h3 className="text-sm font-black uppercase tracking-widest">Create Secure Account</h3>
                  </div>
                  <p className="text-xs text-muted-foreground">Please create a password to track your quote and manage your move.</p>
                  <div className="space-y-2">
                    <Label htmlFor="password">Account Password</Label>
                    <Input id="password" type="password" {...register("password")} placeholder="Min 8 characters" className="h-12" />
                    {errors.password && <p className="text-xs text-destructive font-bold">{errors.password.message}</p>}
                  </div>
                </div>
              )}

              <div className="pt-4 space-y-4">
                <p className="text-[10px] font-black uppercase tracking-widest text-muted-foreground">Apply a Discount (5%)</p>
                <p className="text-xs text-muted-foreground">We’ll ask for proof (a student ID, military ID, or photo ID showing you’re 62 or older) before you pay. The 5% comes off once we’ve verified it.</p>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
                  <div className={`flex items-center gap-3 p-4 rounded-xl border transition-all ${watch("isStudent") ? 'bg-accent/5 border-accent' : 'bg-white border-gray-100'}`}>
                    <Checkbox id="isStudent" checked={watch("isStudent")} onCheckedChange={(val) => setValue("isStudent", val === true)} />
                    <Label htmlFor="isStudent" className="text-xs font-bold flex items-center gap-2 cursor-pointer">
                      <GraduationCap className="h-4 w-4" /> Student
                    </Label>
                  </div>
                  <div className={`flex items-center gap-3 p-4 rounded-xl border transition-all ${watch("isMilitary") ? 'bg-accent/5 border-accent' : 'bg-white border-gray-100'}`}>
                    <Checkbox id="isMilitary" checked={watch("isMilitary")} onCheckedChange={(val) => setValue("isMilitary", val === true)} />
                    <Label htmlFor="isMilitary" className="text-xs font-bold flex items-center gap-2 cursor-pointer">
                      <Shield className="h-4 w-4" /> Military
                    </Label>
                  </div>
                  <div className={`flex items-center gap-3 p-4 rounded-xl border transition-all ${watch("isSenior") ? 'bg-accent/5 border-accent' : 'bg-white border-gray-100'}`}>
                    <Checkbox id="isSenior" checked={watch("isSenior")} onCheckedChange={(val) => setValue("isSenior", val === true)} />
                    <Label htmlFor="isSenior" className="text-xs font-bold flex items-center gap-2 cursor-pointer">
                      <HeartHandshake className="h-4 w-4" /> Senior (62+)
                    </Label>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Step 5: Review */}
          {step === 5 && (
            <div className="space-y-6 animate-fade-in">
              <div className="flex items-center justify-between gap-3 mb-8">
                <div className="flex items-center gap-3">
                  <div className="bg-primary/10 p-2 rounded-lg text-primary"><Package className="h-5 w-5" /></div>
                  <h2 className="text-xl font-bold">Review Details</h2>
                </div>
                <div className="text-right bg-accent/10 border border-accent/20 px-4 py-2 rounded-xl">
                  <p className="text-[10px] font-black uppercase tracking-widest text-accent">Instant Estimate</p>
                  <p className="text-2xl font-black text-primary">${estimatedTotal.toLocaleString()}</p>
                </div>
              </div>
              {/* Three levels of service for the same move (#144). */}
              <fieldset className="grid sm:grid-cols-3 gap-3">
                <legend className="text-sm font-bold mb-2">Choose your service level</legend>
                {(Object.keys(MOVE_TIERS) as MoveTier[]).map(key => {
                  const t = MOVE_TIERS[key], active = selectedTier === key;
                  return (
                    <label key={key} className={`relative cursor-pointer rounded-2xl border-2 p-4 transition-all ${active ? "border-accent bg-accent/5 shadow-md" : "border-gray-200 hover:border-accent/50"}`}>
                      <input type="radio" value={key} {...register("tier")} className="sr-only" />
                      {key === "standard" && <span className="absolute -top-2.5 left-4 bg-primary text-white text-[10px] font-black uppercase tracking-widest px-2 py-0.5 rounded-full">Most popular</span>}
                      <p className="font-black text-primary uppercase tracking-tight">{t.name}</p>
                      <p className="text-xs text-muted-foreground">{t.tagline}</p>
                      <p className="text-2xl font-black text-primary mt-2">${priceFor(key).toLocaleString()}</p>
                      <ul className="mt-2 space-y-1 text-xs text-slate-700">{t.perks.map(p => <li key={p}>✓ {p}</li>)}</ul>
                    </label>
                  );
                })}
              </fieldset>
              <div className="grid grid-cols-2 gap-x-4 gap-y-6 text-sm">
                <div className="space-y-1">
                  <p className="text-muted-foreground uppercase text-[10px] font-bold tracking-widest">From</p>
                  <p className="font-bold text-primary">{watch("pickupAddress") ? `${watch("pickupAddress")}, ` : ""}{watch("pickupZip")}</p>
                  {watch("pickupAccess") && <p>{watch("pickupAccess")}</p>}
                </div>
                <div className="space-y-1">
                  <p className="text-muted-foreground uppercase text-[10px] font-bold tracking-widest">To</p>
                  <p className="font-bold text-primary">{watch("dropoffAddress") ? `${watch("dropoffAddress")}, ` : ""}{watch("dropoffZip")}</p>
                  {watch("dropoffAccess") && <p>{watch("dropoffAccess")}</p>}
                </div>
                {watch("additionalStops") && <div className="col-span-2 space-y-1">
                  <p className="text-muted-foreground uppercase text-[10px] font-bold tracking-widest">Additional stops</p>
                  <p className="whitespace-pre-line break-words">{watch("additionalStops")}</p>
                  <p className="text-sm text-muted-foreground">The instant estimate covers the pickup and drop-off. Our team will confirm pricing for any additional stops.</p>
                </div>}
                <div className="space-y-1">
                  <p className="text-muted-foreground uppercase text-[10px] font-bold tracking-widest">Date</p>
                  <p className="font-bold text-primary">{watch("moveDate")}</p>
                </div>
                <div className="col-span-2 space-y-1">
                  <p className="text-muted-foreground uppercase text-[10px] font-bold tracking-widest">Distance</p>
                  <p className="font-bold text-primary">{distance?.miles ? `About ${distance.miles.toLocaleString()} road miles` : "Not known yet"}{distance?.fee ? ` · mileage $${distance.fee.toLocaleString()} (first ${MILEAGE.includedMiles} miles included)` : distance?.miles ? ` · first ${MILEAGE.includedMiles} miles included` : ""}</p>
                  {!distance?.miles && <p className="text-xs text-amber-700 font-semibold">{NO_DISTANCE}</p>}
                  {distance?.longDistance && <p className="text-xs text-amber-700 font-semibold">This is a long-distance move. This estimate is a starting point; we’ll confirm a fixed long-distance price with you.</p>}
                </div>
                <div className="space-y-1">
                  <p className="text-muted-foreground uppercase text-[10px] font-bold tracking-widest">Size</p>
                  <p className="font-bold text-primary capitalize">{watch("moveSize")}</p>
                </div>
                <div className="col-span-2 space-y-1">
                  <p className="text-muted-foreground uppercase text-[10px] font-bold tracking-widest">Premium Services Selected</p>
                  <div className="flex flex-wrap gap-2 mt-1">
                    {addOns.filter(a => watch(a.id as any)).length > 0 ? (
                      addOns.filter(a => watch(a.id as any)).map(a => (
                        <span key={a.id} className="px-2 py-1 bg-accent/10 text-accent rounded-lg text-[10px] font-bold uppercase">{a.label}</span>
                      ))
                    ) : (
                      <span className="text-xs italic text-muted-foreground">No premium add-ons selected.</span>
                    )}
                  </div>
                </div>
                <div className="col-span-2 space-y-1">
                  <p className="text-muted-foreground uppercase text-[10px] font-bold tracking-widest">Account Status</p>
                  <p className="font-bold text-primary">{watch("name")} • {watch("email")}</p>
                  {user ? (
                    <p className="text-[10px] text-green-600 font-black uppercase mt-1">Logged into existing account</p>
                  ) : (
                    <p className="text-[10px] text-accent font-black uppercase mt-1">New account will be created</p>
                  )}
                </div>
              </div>
              <SmsConsent id="quote-sms-consent" checked={smsConsent} onChange={setSmsConsent} disabled={isSubmitting}/>
              <TermsAcceptance id="quote-terms" checked={termsAccepted} onChange={setTermsAccepted} disabled={isSubmitting}/>
            </div>
          )}

          <div className="flex items-center justify-between mt-12">
            {step > 1 ? (
              <Button type="button" variant="ghost" onClick={prevStep} className="flex items-center gap-2 font-bold h-12">
                <ChevronLeft className="h-4 w-4" /> Back
              </Button>
            ) : <div />}

            {step < totalSteps ? (
              <Button type="button" onClick={event => { event.preventDefault(); void nextStep(); }} className="bg-primary rounded-full px-10 h-12 font-bold flex items-center gap-2 shadow-lg shadow-primary/10">
                Next <ChevronRight className="h-4 w-4" />
              </Button>
            ) : (
              <Button 
                type="submit" 
                disabled={isSubmitting}
                className="bg-accent hover:bg-accent/90 text-white rounded-full px-12 h-14 text-lg font-black uppercase tracking-widest shadow-xl shadow-accent/20"
              >
                {isSubmitting ? (
                  <>
                    <Loader2 className="mr-2 h-5 w-5 animate-spin" />
                    Submitting...
                  </>
                ) : "Submit Request"}
              </Button>
            )}
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
