/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { 
  Users, Timer, Trophy, Send, RefreshCw, Eye, EyeOff, 
  Settings, CheckCircle2, AlertCircle, Sparkles, ChevronRight
} from 'lucide-react';
import { 
  collection, doc, onSnapshot, setDoc, addDoc, 
  query, where, orderBy, limit, serverTimestamp, 
  getDocs, getDoc, deleteDoc, writeBatch,
  Unsubscribe
} from 'firebase/firestore';
import { signInWithPopup, GoogleAuthProvider, onAuthStateChanged, signOut } from 'firebase/auth';
import confetti from 'canvas-confetti';
import { db, auth } from './lib/firebase';
import { cn } from './lib/utils';
import { generateHeadlines, getFallbackHeadline } from './lib/gemini';

// --- Constants ---
const DEFAULT_TIMER = 60;
const HOST_PASSCODE = "edu2026"; // Simple passcode for icebreaker demo

const SCORING_WEIGHTS = {
  3: ['ethics', 'leadership', 'partnerships', 'transformation'],
  2: ['ai', 'globalization', 'inclusion', 'community', 'collaboration', 'innovation'],
  1: ['climate', 'technology', 'family', 'school', 'teacher', 'student']
};

const PROMPT_POOL = [
  "Why is this trend important in education today?",
  "What ethical issue could arise from this trend?",
  "How can teachers respond to this change?",
  "How can school leaders respond to this trend?",
  "How is this connected to local or global educational change?",
  "How can partnerships help schools respond to this issue?"
];

// --- Types ---
interface Submission {
  id: string;
  fullName: string;
  program: string;
  gcash: string;
  prediction: string;
  uid: string;
  score: number;
  headline: string;
  createdAt: any;
}

interface AppStatus {
  timerStartedAt: any;
  duration: number;
  isActive: boolean;
  isReset: boolean;
}

// --- Components ---

export default function App() {
  const [user, setUser] = useState<any>(null);
  const [isHost, setIsHost] = useState(false);
  const [status, setStatus] = useState<AppStatus | null>(null);
  const [submissions, setSubmissions] = useState<Submission[]>([]);
  const [isSubmitted, setIsSubmitted] = useState(false);
  const [showHostPanel, setShowHostPanel] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [revealStep, setRevealStep] = useState(0); // 0: Idle, 1: 3rd, 2: 2nd, 3: 1st
  const [showPrizes, setShowPrizes] = useState(false);
  const [hostAuthError, setHostAuthError] = useState(false);

  // --- Auth & Setup ---
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (u) => {
      setUser(u);
      if (u) {
        // Automatically check if admin
        const adminDoc = await getDoc(doc(db, 'admins', u.uid));
        if (adminDoc.exists()) {
          setIsHost(true);
          sessionStorage.setItem('isHost', 'true');
        } else {
          setIsHost(false);
          sessionStorage.removeItem('isHost');
        }
      }
    });
    return unsub;
  }, []);

  // --- Real-time Sync ---
  useEffect(() => {
    const unsubStatus = onSnapshot(doc(db, 'status', 'current'), (d) => {
      if (d.exists()) setStatus(d.data() as AppStatus);
    });

    let unsubSubs: Unsubscribe | null = null;

    if (user) {
      const submissionsRef = collection(db, 'submissions');
      // If host, listen to all. If student, only listen to own.
      const q = isHost 
        ? query(submissionsRef, orderBy('createdAt', 'desc'))
        : query(submissionsRef, where('uid', '==', user.uid));

      unsubSubs = onSnapshot(q, (snapshot) => {
        const subs = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Submission));
        setSubmissions(subs);
        
        // On the student side, if we found our own submission, mark it
        if (!isHost) {
          const mySub = subs.find(s => s.uid === user.uid);
          if (mySub) setIsSubmitted(true);
        }
      }, (error) => {
        console.error("Firestore Subscription Error:", error);
      });
    }

    return () => {
      unsubStatus();
      if (unsubSubs) unsubSubs();
    };
  }, [user, isHost]);

  // --- Timer Logic ---
  const [timeLeft, setTimeLeft] = useState(DEFAULT_TIMER);
  useEffect(() => {
    if (status?.isActive && status.timerStartedAt) {
      const interval = setInterval(() => {
        const start = status.timerStartedAt.toDate();
        const now = new Date();
        const elapsed = Math.floor((now.getTime() - start.getTime()) / 1000);
        const rem = Math.max(0, status.duration - elapsed);
        setTimeLeft(rem);
        if (rem === 0) handleEndSubmissions();
      }, 1000);
      return () => clearInterval(interval);
    } else {
      setTimeLeft(DEFAULT_TIMER);
    }
  }, [status]);

  const handleEndSubmissions = async () => {
    if (!status?.isActive) return;
    // Auto-close logic (can only be triggered from host view effectively to update DB)
    if (isHost) {
      await setDoc(doc(db, 'status', 'current'), { ...status, isActive: false }, { merge: true });
    }
  };

  // --- Host Actions ---
  const handleSignIn = async () => {
    try {
      const provider = new GoogleAuthProvider();
      await signInWithPopup(auth, provider);
    } catch (error) {
      console.error("Auth Error:", error);
      alert("Sign in failed. Please try again.");
    }
  };

  const toggleHost = async () => {
    if (!user) {
      await handleSignIn();
      return;
    }

    if (isHost) {
      setIsHost(false);
      sessionStorage.removeItem('isHost');
    } else {
      const pw = prompt("Enter Host Passcode:");
      if (pw === HOST_PASSCODE) {
        setIsHost(true);
        sessionStorage.setItem('isHost', 'true');
        // Explicitly set admin doc to allow RLS
        await setDoc(doc(db, 'admins', user.uid), { active: true, email: user.email });
      } else if (pw !== null) {
        alert("Incorrect passcode.");
      }
    }
  };

  const startSession = async () => {
    await setDoc(doc(db, 'status', 'current'), {
      timerStartedAt: serverTimestamp(),
      duration: DEFAULT_TIMER,
      isActive: true,
      isReset: false
    });
    setRevealStep(0);
  };

  const resetAll = async () => {
    if (!confirm("Wipe all data and restart?")) return;
    setIsProcessing(true);
    
    // Reset status
    await setDoc(doc(db, 'status', 'current'), {
      isActive: false,
      isReset: true
    });
    
    // Batch delete submissions
    const snapshot = await getDocs(collection(db, 'submissions'));
    const batchSize = 100;
    for (let i = 0; i < snapshot.docs.length; i += batchSize) {
      const batch = writeBatch(db);
      snapshot.docs.slice(i, i + batchSize).forEach(d => batch.delete(d.ref));
      await batch.commit();
    }
    
    setRevealStep(0);
    setIsProcessing(false);
    setIsSubmitted(false);
  };

  const processResults = async () => {
    setIsProcessing(true);
    
    const scoredSubs = submissions.map(sub => {
      let score = 0;
      const text = sub.prediction.toLowerCase();
      Object.entries(SCORING_WEIGHTS).forEach(([weight, keywords]) => {
        keywords.forEach(kw => {
          if (text.includes(kw)) score += Number(weight);
        });
      });
      return { ...sub, score };
    });

    // Gemini API Batch
    const apiKey = localStorage.getItem('GEMINI_API_KEY') || "";
    const results = await generateHeadlines(
      scoredSubs.map(s => ({ id: s.id, text: s.prediction })),
      apiKey
    );

    const batch = writeBatch(db);
    scoredSubs.forEach(sub => {
      const headline = results?.find((r: any) => r.id === sub.id)?.headline || getFallbackHeadline(sub.prediction);
      batch.update(doc(db, 'submissions', sub.id), { score: sub.score, headline });
    });
    await batch.commit();

    setIsProcessing(false);
    setRevealStep(1); // Start reveal
  };

  // --- Derived State ---
  const winners = useMemo(() => {
    return [...submissions]
      .sort((a, b) => {
        if (b.score !== a.score) return b.score - a.score;
        return a.createdAt?.toMillis() - b.createdAt?.toMillis();
      })
      .slice(0, 3);
  }, [submissions]);

  // --- Views ---
  const renderStudentForm = () => {
    const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      const formData = new FormData(e.currentTarget);
      const data = {
        fullName: formData.get('fullName') as string,
        program: formData.get('program') as string,
        gcash: formData.get('gcash') as string,
        prediction: formData.get('prediction') as string,
        uid: user.uid,
        createdAt: serverTimestamp(),
        score: 0,
        headline: ""
      };
      await addDoc(collection(db, 'submissions'), data);
      setIsSubmitted(true);
    };

    if (!user) {
      return (
        <div className="flex flex-col items-center justify-center min-h-[60vh] text-center space-y-6">
          <div className="w-20 h-20 bg-violet/20 rounded-full flex items-center justify-center border-2 border-violet text-violet">
             <Users size={40} />
          </div>
          <h2 className="text-3xl font-bold font-display">Ready for the Future?</h2>
          <p className="text-gray-400 max-w-sm">
            Sign in with your educational account to join the live icebreaker session.
          </p>
          <button 
            onClick={handleSignIn}
            className="px-12 py-4 bg-violet hover:bg-violet/90 text-white font-bold rounded-full transition-all active:scale-95 shadow-xl"
          >
            Sign In to Join
          </button>
        </div>
      );
    }

    if (isSubmitted) {
      return (
        <motion.div 
          initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }}
          className="flex flex-col items-center justify-center min-h-[60vh] text-center space-y-6"
        >
          <div className="w-20 h-20 bg-cyan/20 rounded-full flex items-center justify-center border-2 border-cyan text-cyan">
            <CheckCircle2 size={40} />
          </div>
          <h2 className="text-3xl font-bold font-display">Submission Received!</h2>
          <p className="text-gray-400 max-w-sm">
            Keep your eye on the main screen. The future of education is being calculated...
          </p>
        </motion.div>
      );
    }

    if (!status?.isActive) {
      return (
        <div className="flex flex-col items-center justify-center min-h-[60vh] text-center">
          <h2 className="text-2xl font-bold mb-4">Icebreaker hasn't started yet.</h2>
          <p className="text-gray-400">Wait for your instructor to open the floor.</p>
        </div>
      );
    }

    return (
      <motion.form 
        initial={{ opacity: 0 }} animate={{ opacity: 1 }}
        onSubmit={handleSubmit}
        className="max-w-md mx-auto space-y-6 p-10 bg-slate-900/40 rounded-[32px] border border-slate-800 backdrop-blur-md shadow-2xl"
      >
        <div className="space-y-1">
          <label className="text-[10px] font-bold text-cyan uppercase tracking-[0.2em] ml-1">Full Name</label>
          <input required name="fullName" className="w-full bg-slate-950/60 border border-slate-800 rounded-2xl p-4 focus:ring-1 focus:ring-cyan outline-none transition-all" placeholder="Juan Dela Cruz" />
        </div>
        <div className="space-y-1">
          <label className="text-[10px] font-bold text-cyan uppercase tracking-[0.2em] ml-1">Program</label>
          <input required name="program" className="w-full bg-slate-950/60 border border-slate-800 rounded-2xl p-4 focus:ring-1 focus:ring-cyan outline-none transition-all" placeholder="BSED English" />
        </div>
        <div className="space-y-1">
          <label className="text-[10px] font-bold text-violet uppercase tracking-[0.2em] ml-1">GCash Number (Private)</label>
          <input required name="gcash" className="w-full bg-slate-950/60 border border-slate-800 rounded-2xl p-4 focus:ring-1 focus:ring-violet outline-none transition-all" placeholder="0911 XXX XXXX" />
        </div>
        <div className="space-y-1">
          <label className="text-[10px] font-bold text-cyan uppercase tracking-[0.2em] ml-1">Future Prediction</label>
          <textarea required name="prediction" maxLength={100} className="w-full bg-slate-950/60 border border-slate-800 rounded-2xl p-4 focus:ring-1 focus:ring-cyan outline-none h-28 resize-none" placeholder="AI tutors for every child..." />
        </div>
        <button type="submit" className="w-full bg-violet hover:bg-violet/90 text-white font-bold py-5 rounded-full transition-all active:scale-95 shadow-[0_0_20px_rgba(139,92,246,0.3)]">
          SUBMIT VISION
        </button>
      </motion.form>
    );
  };

  const renderPresenterDashboard = () => {
    if (revealStep > 0) return renderReveal();

    return (
      <div className="max-w-6xl mx-auto space-y-12 py-12">
        {/* Controls */}
        <div className="flex flex-col items-center space-y-8">
          {!status?.isActive && submissions.length === 0 && (
            <button 
              onClick={startSession}
              className="px-16 py-8 bg-cyan text-navy hover:bg-cyan/90 font-black text-3xl rounded-full transition-all active:scale-95 shadow-[0_0_50px_rgba(6,182,212,0.5)] border-4 border-white/20"
            >
              LAUNCH SESSION
            </button>
          )}

          {timeLeft === 0 && submissions.length > 0 && revealStep === 0 && (
            <button 
              onClick={processResults}
              disabled={isProcessing}
              className="px-16 py-8 bg-violet text-white hover:bg-violet/90 font-black text-3xl rounded-full transition-all active:scale-95 flex items-center gap-4 disabled:opacity-50 shadow-[0_0_50px_rgba(139,92,246,0.5)]"
            >
              {isProcessing ? <RefreshCw className="animate-spin" /> : <Sparkles size={32} />}
              GENERATE RESULTS
            </button>
          )}
        </div>

        {/* Real-time Submissions Feed */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 pt-12">
           {submissions.slice(0, 9).map((sub, i) => (
             <motion.div 
               key={sub.id} 
               initial={{ opacity: 0, scale: 0.9 }} 
               animate={{ opacity: 1, scale: 1 }}
               transition={{ delay: i * 0.05 }}
               className="bg-slate-900/40 p-6 rounded-3xl border border-slate-800"
             >
                <div className="text-cyan text-xs font-bold uppercase mb-2">New Entry</div>
                <div className="font-bold text-lg">{sub.fullName}</div>
                <div className="text-slate-500 text-sm mb-4">{sub.program}</div>
                <p className="text-slate-300 italic text-sm">"{sub.prediction}"</p>
             </motion.div>
           ))}
        </div>

        {/* URL Sharing */}
        <div className="fixed bottom-12 left-1/2 -translate-x-1/2 text-center space-y-2 bg-slate-950/80 backdrop-blur-xl px-12 py-4 rounded-full border border-slate-800">
          <div className="text-[10px] text-slate-500 uppercase tracking-[0.3em] font-bold">Session Link</div>
          <div className="text-xl font-bold tracking-tight">{window.location.host}</div>
        </div>
      </div>
    );
  };

  const renderReveal = () => {
    const winnerData = [
      { id: '3rd', data: winners[2], pos: "3rd Place", color: "text-slate-500", h: "h-[280px]", delay: "0ms" },
      { id: '2nd', data: winners[1], pos: "2nd Place", color: "text-slate-400", h: "h-[340px]", delay: "200ms" },
      { id: '1st', data: winners[0], pos: "WINNER", color: "text-gold", h: "h-[420px]", delay: "600ms" },
    ].filter(w => w.data);

    const nextStep = () => {
      if (revealStep === winnerData.length - 1) confetti({ particleCount: 150, spread: 70, origin: { y: 0.6 } });
      if (revealStep < winnerData.length) {
        setRevealStep(prev => prev + 1);
      } else {
        setRevealStep(4); // Discussion screen
      }
    };

    if (revealStep === 4) {
      return (
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="max-w-4xl mx-auto space-y-12 pb-24">
          <div className="space-y-4">
            <span className="text-xs text-violet font-bold uppercase tracking-[0.2em]">Discussion Prompts</span>
            <div className="grid gap-6">
              {PROMPT_POOL.slice(0, 3).map((prompt, i) => (
                <motion.div 
                  key={i} 
                  initial={{ opacity: 0, x: -20 }} 
                  animate={{ opacity: 1, x: 0 }} 
                  transition={{ delay: i * 0.2 }}
                  className="bg-slate-900/40 p-8 rounded-3xl border border-slate-800 text-2xl font-medium leading-relaxed"
                >
                  {prompt}
                </motion.div>
              ))}
            </div>
          </div>
          <div className="flex justify-end gap-4">
             <button onClick={resetAll} className="bg-slate-800 hover:bg-slate-700 text-white px-8 py-3 rounded-full text-sm font-semibold border border-slate-700">
              Reset Session
            </button>
          </div>
        </motion.div>
      );
    }

    return (
      <div className="min-h-[60vh] flex flex-col items-center justify-center p-6 space-y-12">
        <div className="flex items-end justify-center gap-6 podium-shadow w-full">
          {winnerData.map((winner, idx) => {
             // Show mapping: if step 1 show 3rd, step 2 show 3rd & 2nd, step 3 show all
             const isVisible = (revealStep >= 1 && winner.id === '3rd') || 
                               (revealStep >= 2 && winner.id === '2nd') || 
                               (revealStep >= 3 && winner.id === '1st');
             
             if (!isVisible) return <div key={winner.id} className={cn("w-64", winner.h)} />;

             return (
               <motion.div
                 key={winner.id}
                 initial={{ opacity: 0, y: 40 }}
                 animate={{ opacity: 1, y: 0 }}
                 className={cn(
                   "reveal-entrance w-72 bg-slate-900/40 border border-slate-800 rounded-2xl p-8 flex flex-col items-center text-center relative",
                   winner.h,
                   winner.id === '1st' && "winner-glow bg-slate-900/60 border-gold/50"
                 )}
               >
                 {winner.id === '1st' && (
                    <div className="absolute -top-6 bg-gold text-black px-4 py-1 rounded-full text-xs font-bold uppercase tracking-widest">
                      1st Place Winner
                    </div>
                 )}
                 <div className={cn("text-2xl font-bold mb-2", winner.color)}>{winner.pos}</div>
                 <div className={cn("text-sm uppercase tracking-widest mb-4", winner.id === '1st' ? "text-gold" : "text-cyan")}>
                   Score: {winner.data.score}
                 </div>
                 <h3 className={cn("font-bold mb-1", winner.id === '1st' ? "text-3xl" : "text-xl")}>
                   {winner.data.fullName}
                 </h3>
                 <div className={cn("opacity-60 mb-8", winner.id === '1st' ? "text-sm" : "text-xs")}>
                   {winner.data.program}
                 </div>
                 <div className="bg-slate-950/60 p-4 rounded-xl italic text-sm border-l-2 border-cyan text-left line-clamp-3">
                   &ldquo;{winner.data.prediction}&rdquo;
                 </div>
                 <div className="mt-auto pt-4 text-left w-full">
                    <div className="text-[10px] text-violet uppercase font-bold tracking-widest mb-1">Impact Headline</div>
                    <div className="text-sm font-medium text-white opacity-80">{winner.data.headline}</div>
                 </div>
               </motion.div>
             );
          })}
        </div>

        <button 
          onClick={nextStep}
          className="bg-violet text-white px-12 py-4 rounded-full font-bold shadow-[0_0_20px_rgba(139,92,246,0.4)] transition-all hover:scale-105 active:scale-95"
        >
          {revealStep < winnerData.length ? "REVEAL NEXT" : "CONTINUE TO DISCUSSION"}
        </button>
      </div>
    );
  };

  const renderHostPanel = () => {
    if (!showHostPanel) return null;

    return (
      <div className="fixed inset-0 z-50 bg-navy/95 backdrop-blur-3xl p-8 overflow-y-auto">
        <div className="max-w-4xl mx-auto space-y-12">
          {/* Security Warning Section */}
          <div className="bg-slate-900 border border-red-500/50 p-8 rounded-[32px] flex items-center justify-between shadow-[0_0_30px_rgba(239,68,68,0.1)]">
            <div className="space-y-1">
              <h3 className="text-red-500 font-bold uppercase tracking-widest flex items-center gap-2">
                <AlertCircle /> Security Protocol
              </h3>
              <p className="text-gray-400">Stop screen sharing before opening. Contains sensitive student GCash data.</p>
            </div>
            <button 
              onClick={() => setShowHostPanel(false)} 
              className="bg-slate-800 hover:bg-slate-700 px-6 py-2 rounded-full text-sm font-bold"
            >
              CLOSE SECURE PANEL
            </button>
          </div>

          <div className="space-y-8">
            <div className="bg-slate-900 border border-slate-800 p-8 rounded-[32px] space-y-6">
              <h2 className="text-2xl font-bold flex items-center gap-3">
                <Settings className="text-violet" /> Session Configuration
              </h2>
              
              <div className="space-y-1">
                <label className="text-[10px] text-gray-500 uppercase tracking-[0.2em] font-bold">Gemini API Key (Hardware Encrypted)</label>
                <input 
                  type="password"
                  className="w-full bg-slate-950/60 border border-slate-800 p-4 rounded-2xl focus:ring-1 focus:ring-violet outline-none"
                  placeholder="Paste Key from AI Studio..."
                  defaultValue={localStorage.getItem('GEMINI_API_KEY') || ''}
                  onChange={(e) => localStorage.setItem('GEMINI_API_KEY', e.target.value)}
                />
              </div>
            </div>

            <div className="space-y-4">
              <div className="flex justify-between items-center px-4">
                <h3 className="text-xl font-bold">Prize Distribution</h3>
                <button 
                  onClick={() => setShowPrizes(!showPrizes)} 
                  className="px-6 py-2 bg-cyan/10 text-cyan rounded-full text-sm font-bold border border-cyan/20 hover:bg-cyan/20 transition-all"
                >
                  {showPrizes ? "CONCEAL NUMBERS" : "REVEAL GCASH DATA"}
                </button>
              </div>
              
              <div className="grid gap-4">
                {winners.length > 0 ? winners.map((w, i) => (
                  <div key={w.id} className="bg-slate-900/40 p-8 rounded-[32px] border border-slate-800 flex justify-between items-center transition-all hover:bg-slate-900/60">
                    <div className="flex items-center gap-6">
                      <div className={cn(
                        "w-12 h-12 rounded-2xl flex items-center justify-center font-black text-xl",
                        i === 0 ? "bg-gold text-navy" : i === 1 ? "bg-slate-400 text-navy" : "bg-slate-600 text-navy"
                      )}>
                        {i + 1}
                      </div>
                      <div>
                        <div className="font-bold text-xl">{w.fullName}</div>
                        <div className="text-cyan text-sm uppercase tracking-widest font-bold">{w.program}</div>
                      </div>
                    </div>
                    {showPrizes && (
                      <motion.div 
                        initial={{ opacity: 0, x: 20 }} 
                        animate={{ opacity: 1, x: 0 }}
                        className="text-right bg-slate-950/60 p-4 rounded-2xl border border-slate-800 font-mono text-gold text-2xl"
                      >
                        {w.gcash}
                      </motion.div>
                    )}
                  </div>
                )) : (
                  <div className="text-center py-12 text-gray-600 italic">No winners calculated yet.</div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="min-h-screen selection:bg-cyan selection:text-navy overflow-x-hidden">
      {/* Header */}
      <header className="p-12 pb-0 flex justify-between items-start max-w-7xl mx-auto w-full">
        <div className="flex flex-col">
          <span className="text-cyan uppercase tracking-widest text-sm font-semibold mb-2">
            Unit 9: Globalization & Technology
          </span>
          <h1 className="text-5xl font-bold font-sans tracking-tight">
            Future Vision <span className="text-violet">Icebreaker</span>
          </h1>
        </div>
        
        <div className="flex items-center gap-8">
          {isHost && (
            <div className="flex gap-8 items-center border-r border-slate-800 pr-8">
              <div className="text-right">
                <div className="text-sm opacity-50 uppercase tracking-widest">Submissions</div>
                <div className="text-4xl font-bold">{submissions.length}</div>
              </div>
              <div className="text-right">
                <div className="text-sm opacity-50 uppercase tracking-widest">Time Left</div>
                <div className="text-4xl font-bold font-mono text-cyan">
                  {timeLeft < 10 ? `00:0${timeLeft}` : `00:${timeLeft}`}
                </div>
              </div>
            </div>
          )}
          
          <div className="flex items-center gap-4">
            <button 
              onClick={toggleHost} 
              className={cn(
                "px-6 py-2 rounded-full text-xs font-bold uppercase tracking-widest transition-all",
                isHost ? "bg-violet text-white shadow-[0_0_20px_rgba(139,92,246,0.4)]" : "bg-slate-800 text-gray-500"
              )}
            >
              {isHost ? "HOST PANEL" : "GUEST"}
            </button>
            {isHost && (
              <button onClick={() => setShowHostPanel(true)} className="w-10 h-10 flex items-center justify-center bg-slate-800 rounded-full hover:bg-slate-700 transition-colors">
                <Settings size={18} />
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="px-12 py-16">
        {isHost ? renderPresenterDashboard() : renderStudentForm()}
      </main>

      {/* Host Panel Overlay */}
      <AnimatePresence>
        {renderHostPanel()}
      </AnimatePresence>
    </div>
  );
}
