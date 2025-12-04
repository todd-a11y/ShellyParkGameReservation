import React, { useState, useEffect, useMemo } from 'react';
import { initializeApp } from 'firebase/app';
import { 
  getFirestore, collection, query, where, getDocs, addDoc, 
  deleteDoc, doc, updateDoc, onSnapshot, serverTimestamp 
} from 'firebase/firestore';
import { getAuth, signInWithPopup, GoogleAuthProvider, signOut, onAuthStateChanged } from 'firebase/auth';
import { 
  Calendar, Clock, User, LogOut, Loader2, Trash2, 
  Plus, Edit2, MapPin, AlertCircle, CheckCircle 
} from 'lucide-react';

// --- CONFIGURATION ---
const firebaseConfig = {
  apiKey: "AIzaSyD5gVvj_RBuMad0FJC9Se3Yc911_whXqa0",
  authDomain: "shelly-park-field-reservation.firebaseapp.com",
  projectId: "shelly-park-field-reservation",
  storageBucket: "shelly-park-field-reservation.firebasestorage.app",
  messagingSenderId: "1039486150894",
  appId: "1:1039486150894:web:f7484b27fac6972a982bff",
  measurementId: "G-R1SGDL4EB4"
};

// --- LOGIC PORTED FROM APPS SCRIPT ---
// This replaces your calculatePotentialSlotsForDay function
const calculatePotentialSlots = (dateString, fieldTypeString) => {
  if (!dateString || !fieldTypeString) return [];
  
  const date = new Date(dateString + 'T00:00:00');
  const currentMonth = date.getMonth(); // 0-11
  const dayOfMonth = date.getDate();
  const dayOfWeek = date.getDay(); // 0 (Sun) - 6 (Sat) in JS
  
  // Parse field types (e.g., "Grass, Lit")
  const types = fieldTypeString.toLowerCase().split(',').map(s => s.trim());

  // --- SEASON RULES ---
  // Outdoor fields are closed before April 1st (Jan=0, Feb=1, Mar=2)
  // AND closed after November 15th.
  // We allow 'indoor' fields to remain open year-round.
  const isEarlySeason = currentMonth < 3; // Jan, Feb, Mar
  const isLateSeason = (currentMonth === 10 && dayOfMonth > 15) || currentMonth === 11; // Nov 16+ or Dec

  if ((isEarlySeason || isLateSeason) && !types.includes('indoor')) {
    return [];
  }
  
  // Special Period Logic (July 7th - August 22nd roughly)
  // Note: Your GAS code used specific hardcoded dates.
  const isSpecialPeriod = (
    (currentMonth === 6 && dayOfMonth >= 7) || // July 7+
    (currentMonth === 7 && dayOfMonth <= 22)   // Aug 22-
  );

  let baseSlotsStart = [];
  let slotDuration = 90;

  if (isSpecialPeriod) {
    if (types.includes('summer')) {
      slotDuration = 90;
      baseSlotsStart = ["17:15", "19:00"];
    } else {
      return []; // Non-summer fields closed during special period
    }
  } else {
    // Normal Season
    if (types.includes('summer')) return []; // Summer fields closed in normal season
    
    if (types.includes('indoor')) {
      slotDuration = 60;
      // Weekend (Sat=6, Sun=0 in JS)
      if (dayOfWeek === 0 || dayOfWeek === 6) {
        baseSlotsStart = Array.from({length: 14}, (_, i) => (i + 8).toString().padStart(2, '0') + ':00');
      } else {
        baseSlotsStart = Array.from({length: 5}, (_, i) => (i + 17).toString().padStart(2, '0') + ':00');
      }
    } else {
      // Outdoor Normal
      slotDuration = 90;
      const weekendSlots = ["09:00", "10:30", "12:00", "13:30", "15:00", "16:30", "18:00"];
      const weekdaySlots = ["18:00"];
      
      baseSlotsStart = (dayOfWeek === 0 || dayOfWeek === 6) ? weekendSlots : weekdaySlots;
      
      if (types.includes('lit')) {
        // Add late slot for lit fields
        if (!baseSlotsStart.includes("19:30")) baseSlotsStart.push("19:30");
      }
    }
  }

  // Helper to add minutes to time string
  const addMinutes = (time, mins) => {
    const [h, m] = time.split(':').map(Number);
    const date = new Date();
    date.setHours(h, m + mins);
    return date.toTimeString().slice(0, 5);
  };

  return baseSlotsStart.map(start => ({
    start,
    end: addMinutes(start, slotDuration)
  }));
};

// --- MOCK DATA FOR DEMO MODE ---
const MOCK_FIELDS = [
  { id: 'f1', name: 'Field 1 (Turf)', type: 'Lit', size: 'Full' },
  { id: 'f2', name: 'Field 2 (Grass)', type: 'Standard', size: 'Full' },
  { id: 'f3', name: 'Field 3 (Indoor)', type: 'Indoor', size: 'Small' },
  { id: 'f4', name: 'Summer Field', type: 'Summer', size: 'Full' },
];

// --- COMPONENTS ---

export default function App() {
  // --- STATE ---
  const [user, setUser] = useState(null);
  const [view, setView] = useState('schedule'); // 'schedule' or 'my-bookings'
  const [selectedDate, setSelectedDate] = useState(new Date().toISOString().split('T')[0]);
  
  // Data State
  const [fields, setFields] = useState([]);
  const [reservations, setReservations] = useState([]);
  const [loading, setLoading] = useState(true);
  
  // Modal State
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [modalData, setModalData] = useState(null); // { field, slot, existingReservation? }
  const [formData, setFormData] = useState({ coach: '', team: '', opponent: '' });
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // System State
  const [isDemo, setIsDemo] = useState(true);
  const [firebaseApp, setFirebaseApp] = useState(null);
  const [auth, setAuth] = useState(null);
  const [db, setDb] = useState(null);

  // --- INITIALIZATION ---
  useEffect(() => {
    const initFirebase = async () => {
      if (firebaseConfig.apiKey) {
        try {
          const app = initializeApp(firebaseConfig);
          const authInstance = getAuth(app);
          const dbInstance = getFirestore(app);
          
          setFirebaseApp(app);
          setAuth(authInstance);
          setDb(dbInstance);
          setIsDemo(false);

          onAuthStateChanged(authInstance, (u) => setUser(u));
          
          // Load Fields from Firestore
          const fieldsSnap = await getDocs(collection(dbInstance, 'fields'));
          if (!fieldsSnap.empty) {
            const loadedFields = fieldsSnap.docs.map(d => ({ id: d.id, ...d.data() }));
            
            // Sort fields naturally by name (e.g., Field 1, Field 2, Field 10)
            loadedFields.sort((a, b) => 
              a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })
            );

            setFields(loadedFields);
          } else {
            // Fallback if DB empty but connected (warns user to add fields)
            console.warn("Connected to Firebase but 'fields' collection is empty.");
            setFields([]); 
          }
        } catch (e) {
          console.error("Firebase Init Failed:", e);
          setIsDemo(true);
          setFields(MOCK_FIELDS);
        }
      } else {
        setIsDemo(true);
        setFields(MOCK_FIELDS);
      }
      setLoading(false);
    };

    initFirebase();
  }, []);

  // --- DATA LISTENER (Real-time updates) ---
  useEffect(() => {
    if (isDemo || !db) return;

    // Listen for reservations on the selected date
    const q = query(
      collection(db, 'reservations'), 
      where('date', '==', selectedDate)
    );

    const unsubscribe = onSnapshot(q, (snapshot) => {
      const resData = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
      setReservations(resData);
    });

    return () => unsubscribe();
  }, [selectedDate, db, isDemo]);

  // --- HANDLERS ---

  const handleLogin = async () => {
    if (isDemo) {
      setUser({ email: 'demo@coach.com', displayName: 'Demo Coach', uid: 'demo123' });
    } else {
      const provider = new GoogleAuthProvider();
      await signInWithPopup(auth, provider);
    }
  };

  const handleLogout = () => {
    if (isDemo) {
      setUser(null);
    } else {
      signOut(auth);
    }
  };

  const openBookingModal = (field, slot, existingRes = null) => {
    if (!user) {
      alert("Please sign in to book a field.");
      return;
    }
    setModalData({ field, slot, existingRes });
    if (existingRes) {
      setFormData({ 
        coach: existingRes.coachName, 
        team: existingRes.teamName, 
        opponent: existingRes.opponentName 
      });
    } else {
      setFormData({ coach: user.displayName || '', team: '', opponent: '' });
    }
    setError('');
    setIsModalOpen(true);
  };

  const handleSubmitReservation = async (e) => {
    e.preventDefault();
    setSubmitting(true);
    setError('');

    if (!formData.coach || !formData.team) {
      setError('Coach and Team Name are required.');
      setSubmitting(false);
      return;
    }

    try {
      const payload = {
        fieldId: modalData.field.id,
        date: selectedDate,
        startTime: modalData.slot.start,
        endTime: modalData.slot.end,
        coachName: formData.coach,
        teamName: formData.team,
        opponentName: formData.opponent,
        reservedByEmail: user.email,
        reservedByUid: user.uid,
        updatedAt: isDemo ? new Date().toISOString() : serverTimestamp()
      };

      if (isDemo) {
        // Mock success
        const newRes = { ...payload, id: Math.random().toString(), status: 'Confirmed' };
        if (modalData.existingRes) {
           setReservations(prev => prev.map(r => r.id === modalData.existingRes.id ? newRes : r));
        } else {
           setReservations(prev => [...prev, newRes]);
        }
        setTimeout(() => {
          setIsModalOpen(false);
          setSubmitting(false);
        }, 500);
        return;
      }

      // REAL FIREBASE LOGIC
      if (modalData.existingRes) {
        // Update
        await updateDoc(doc(db, 'reservations', modalData.existingRes.id), payload);
      } else {
        // Create - Check for conflict first (simple check)
        const q = query(
          collection(db, 'reservations'),
          where('date', '==', selectedDate),
          where('fieldId', '==', modalData.field.id),
          where('startTime', '==', modalData.slot.start)
        );
        const snapshot = await getDocs(q);
        if (!snapshot.empty) {
          throw new Error("This slot was just booked by someone else!");
        }
        await addDoc(collection(db, 'reservations'), {
          ...payload,
          status: 'Confirmed',
          createdAt: serverTimestamp()
        });
      }
      setIsModalOpen(false);
    } catch (err) {
      setError(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (resId) => {
    if (!confirm("Are you sure you want to cancel this reservation?")) return;
    
    if (isDemo) {
      setReservations(prev => prev.filter(r => r.id !== resId));
      return;
    }

    try {
      await deleteDoc(doc(db, 'reservations', resId));
      // Optionally write to 'logs' collection here
    } catch (err) {
      alert("Error deleting: " + err.message);
    }
  };

  // --- RENDER HELPERS ---

  const renderSlot = (field, slot) => {
    // Find if booked
    const booking = reservations.find(r => 
      r.fieldId === field.id && 
      r.startTime === slot.start
    );

    const isMyBooking = booking && user && booking.reservedByEmail === user.email;
    const isBooked = !!booking;

    let cellClass = "p-3 border rounded-lg mb-2 text-sm transition-all duration-200 ";
    
    if (isMyBooking) {
      cellClass += "bg-blue-100 border-blue-300 hover:bg-blue-200 cursor-pointer";
    } else if (isBooked) {
      cellClass += "bg-red-50 border-red-200 opacity-80 cursor-not-allowed";
    } else {
      cellClass += "bg-white hover:bg-green-50 border-gray-200 hover:border-green-300 cursor-pointer shadow-sm";
    }

    return (
      <div 
        key={`${field.id}-${slot.start}`} 
        className={cellClass}
        onClick={() => {
          if (isMyBooking) openBookingModal(field, slot, booking);
          else if (!isBooked) openBookingModal(field, slot);
        }}
      >
        <div className="flex justify-between items-center mb-1">
          <span className="font-bold text-gray-700">{slot.start} - {slot.end}</span>
          {isMyBooking && <Edit2 size={12} className="text-blue-600"/>}
        </div>
        
        {booking ? (
          <div className="truncate">
            <div className="font-medium text-gray-900 truncate">{booking.teamName}</div>
            <div className="text-xs text-gray-500 truncate">Coach: {booking.coachName}</div>
          </div>
        ) : (
          <div className="flex items-center text-green-600 text-xs font-medium">
             <Plus size={12} className="mr-1"/> Available
          </div>
        )}
      </div>
    );
  };

  // --- RENDER MAIN UI ---

  if (loading) return <div className="h-screen flex items-center justify-center"><Loader2 className="animate-spin text-blue-600" size={40} /></div>;

  return (
    <div className="min-h-screen bg-gray-50 text-gray-800 font-sans">
      {/* Navbar */}
      <nav className="bg-white border-b shadow-sm sticky top-0 z-10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex justify-between h-16">
            <div className="flex items-center">
              <Calendar className="h-6 w-6 text-blue-600 mr-2" />
              {/* UPDATED HEADER TEXT */}
              <span className="font-bold text-xl tracking-tight">Shelly Park Game Field Reservation</span>
            </div>
            <div className="flex items-center space-x-4">
              {user ? (
                <>
                  <span className="text-sm text-gray-600 hidden md:block">Hi, {user.displayName}</span>
                  <button 
                    onClick={handleLogout}
                    className="flex items-center text-sm text-red-600 hover:text-red-800 font-medium"
                  >
                    <LogOut size={16} className="mr-1" /> Sign Out
                  </button>
                </>
              ) : (
                <button 
                  onClick={handleLogin}
                  className="bg-blue-600 text-white px-4 py-2 rounded-md text-sm font-medium hover:bg-blue-700 transition"
                >
                  Sign In to Book
                </button>
              )}
            </div>
          </div>
        </div>
      </nav>

      {/* Main Content */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        
        {isDemo && (
          <div className="bg-yellow-50 border-l-4 border-yellow-400 p-4 mb-6 rounded-r-md">
            <div className="flex">
              <div className="flex-shrink-0">
                <AlertCircle className="h-5 w-5 text-yellow-400" />
              </div>
              <div className="ml-3">
                <p className="text-sm text-yellow-700">
                  <strong>Demo Mode Active:</strong> Connection failed. Using local mock data.
                </p>
              </div>
            </div>
          </div>
        )}
        
        {!isDemo && fields.length === 0 && (
           <div className="bg-blue-50 border-l-4 border-blue-400 p-4 mb-6 rounded-r-md">
            <div className="flex">
              <div className="flex-shrink-0">
                <AlertCircle className="h-5 w-5 text-blue-400" />
              </div>
              <div className="ml-3">
                <p className="text-sm text-blue-700">
                  <strong>Connected to Firebase!</strong> No fields found in database. 
                  <br/>Please create a collection called 'fields' in Firestore and add your fields.
                </p>
              </div>
            </div>
          </div>
        )}

        {/* Controls */}
        <div className="flex flex-col md:flex-row justify-between items-center mb-6 space-y-4 md:space-y-0">
          <div className="flex items-center space-x-4 w-full md:w-auto">
            <div className="relative">
              <input 
                type="date" 
                value={selectedDate}
                onChange={(e) => setSelectedDate(e.target.value)}
                className="pl-10 pr-4 py-2 border rounded-lg shadow-sm focus:ring-2 focus:ring-blue-500 focus:outline-none"
              />
              <Calendar className="absolute left-3 top-2.5 h-4 w-4 text-gray-400" />
            </div>
            <div className="text-sm text-gray-500">
              Showing schedule for <span className="font-semibold text-gray-900">{new Date(selectedDate + 'T12:00:00').toDateString()}</span>
            </div>
          </div>

          {user && (
             <div className="flex space-x-2 bg-gray-200 p-1 rounded-lg">
                <button 
                  onClick={() => setView('schedule')}
                  className={`px-4 py-1.5 rounded-md text-sm font-medium transition ${view === 'schedule' ? 'bg-white shadow text-blue-600' : 'text-gray-600 hover:text-gray-900'}`}
                >
                  Daily Schedule
                </button>
                <button 
                  onClick={() => setView('my-bookings')}
                  className={`px-4 py-1.5 rounded-md text-sm font-medium transition ${view === 'my-bookings' ? 'bg-white shadow text-blue-600' : 'text-gray-600 hover:text-gray-900'}`}
                >
                  My Bookings
                </button>
             </div>
          )}
        </div>

        {/* VIEW: Daily Schedule */}
        {view === 'schedule' && (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
            {fields.map(field => {
              // Calculate slots for THIS field on THIS day
              const slots = calculatePotentialSlots(selectedDate, field.type);
              
              return (
                <div key={field.id} className="bg-white rounded-xl shadow-sm border border-gray-200 overflow-hidden flex flex-col">
                  <div className="bg-gray-50 p-4 border-b border-gray-100">
                    <h3 className="font-bold text-lg text-gray-800">{field.name}</h3>
                    <div className="flex items-center text-xs text-gray-500 mt-1 space-x-2">
                       <span>{field.size}</span>
                    </div>
                  </div>
                  <div className="p-4 flex-grow bg-gray-50/50">
                    {slots.length > 0 ? (
                      slots.map(slot => renderSlot(field, slot))
                    ) : (
                      <div className="text-center py-8 text-gray-400 text-sm italic">
                        No slots available for this field type today.
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* VIEW: My Bookings */}
        {view === 'my-bookings' && (
          <div className="bg-white rounded-xl shadow border overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-100 flex justify-between items-center">
              <h3 className="text-lg font-bold text-gray-800">My Reservations</h3>
              <span className="text-xs text-gray-500">Currently active only</span>
            </div>
            <div className="divide-y divide-gray-100">
              {reservations.length > 0 ? ( // Note: In real app, query 'where user == me' across all dates
                 reservations.filter(r => r.reservedByEmail === user.email).map(r => {
                   const field = fields.find(f => f.id === r.fieldId) || { name: 'Unknown Field' };
                   return (
                     <div key={r.id} className="p-4 sm:px-6 hover:bg-gray-50 flex flex-col sm:flex-row justify-between items-start sm:items-center">
                       <div>
                         <div className="flex items-center text-blue-600 font-bold mb-1">
                           <Calendar size={16} className="mr-2"/> 
                           {r.date} @ {r.startTime} - {r.endTime}
                         </div>
                         <div className="text-gray-900 font-medium">{field.name}</div>
                         <div className="text-sm text-gray-500">
                           {r.teamName} vs {r.opponentName || 'Practice'} (Coach: {r.coachName})
                         </div>
                       </div>
                       <div className="mt-4 sm:mt-0 flex space-x-3">
                         <button 
                           onClick={() => openBookingModal(field, {start: r.startTime, end: r.endTime}, r)}
                           className="text-blue-600 hover:text-blue-800 text-sm font-medium flex items-center"
                         >
                           <Edit2 size={16} className="mr-1"/> Edit
                         </button>
                         <button 
                           onClick={() => handleDelete(r.id)}
                           className="text-red-600 hover:text-red-800 text-sm font-medium flex items-center"
                         >
                           <Trash2 size={16} className="mr-1"/> Cancel
                         </button>
                       </div>
                     </div>
                   );
                 })
              ) : (
                <div className="p-8 text-center text-gray-500">
                  You don't have any reservations on {selectedDate}.
                </div>
              )}
            </div>
          </div>
        )}
      </main>

      {/* Booking Modal */}
      {isModalOpen && modalData && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-center justify-center p-4 z-50">
          <div className="bg-white rounded-xl shadow-xl max-w-md w-full overflow-hidden">
            <div className="bg-blue-600 px-6 py-4 flex justify-between items-center">
              <h3 className="text-white font-bold text-lg">
                {modalData.existingRes ? 'Edit Reservation' : 'Confirm Reservation'}
              </h3>
              <button onClick={() => setIsModalOpen(false)} className="text-blue-200 hover:text-white">
                <Plus size={24} className="transform rotate-45" />
              </button>
            </div>
            
            <form onSubmit={handleSubmitReservation} className="p-6">
              <div className="mb-6 bg-blue-50 p-4 rounded-lg border border-blue-100">
                <div className="flex justify-between text-sm mb-1">
                  <span className="text-gray-500">Field:</span>
                  <span className="font-semibold text-gray-800">{modalData.field.name}</span>
                </div>
                <div className="flex justify-between text-sm mb-1">
                  <span className="text-gray-500">Date:</span>
                  <span className="font-semibold text-gray-800">{selectedDate}</span>
                </div>
                <div className="flex justify-between text-sm">
                  <span className="text-gray-500">Time:</span>
                  <span className="font-semibold text-gray-800">{modalData.slot.start} - {modalData.slot.end}</span>
                </div>
              </div>

              {error && (
                <div className="mb-4 p-3 bg-red-50 text-red-600 text-sm rounded-md flex items-start">
                  <AlertCircle size={16} className="mr-2 mt-0.5 flex-shrink-0" />
                  {error}
                </div>
              )}

              <div className="space-y-4">
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Coach Name</label>
                  <input
                    required
                    type="text"
                    value={formData.coach}
                    onChange={e => setFormData({...formData, coach: e.target.value})}
                    className="w-full px-3 py-2 border rounded-md focus:ring-blue-500 focus:border-blue-500 outline-none"
                    placeholder="Enter coach name"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Team Name</label>
                  <input
                    required
                    type="text"
                    value={formData.team}
                    onChange={e => setFormData({...formData, team: e.target.value})}
                    className="w-full px-3 py-2 border rounded-md focus:ring-blue-500 focus:border-blue-500 outline-none"
                    placeholder="e.g. Tigers U12"
                  />
                </div>
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1">Opponent (Optional)</label>
                  <input
                    type="text"
                    value={formData.opponent}
                    onChange={e => setFormData({...formData, opponent: e.target.value})}
                    className="w-full px-3 py-2 border rounded-md focus:ring-blue-500 focus:border-blue-500 outline-none"
                    placeholder="e.g. Scrimmage or Team B"
                  />
                </div>
              </div>

              <div className="mt-8 flex space-x-3">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="flex-1 px-4 py-2 border border-gray-300 text-gray-700 rounded-md hover:bg-gray-50 font-medium"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="flex-1 px-4 py-2 bg-blue-600 text-white rounded-md hover:bg-blue-700 font-medium flex justify-center items-center"
                >
                  {submitting ? <Loader2 className="animate-spin h-5 w-5"/> : (modalData.existingRes ? 'Update' : 'Confirm Book')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}