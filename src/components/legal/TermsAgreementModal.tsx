import React from 'react';
import { ShieldCheck, X } from 'lucide-react';

interface TermsAgreementModalProps {
  isOpen: boolean;
  onClose: () => void;
  onAgree: () => void;
  onOpenLegalDoc: (tab: 'terms' | 'privacy') => void;
}

export const TermsAgreementModal: React.FC<TermsAgreementModalProps> = ({
  isOpen,
  onClose,
  onAgree,
  onOpenLegalDoc,
}) => {
  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/75 backdrop-blur-sm animate-in fade-in duration-150">
      <div className="bg-neutral-900 text-white w-full max-w-sm rounded-3xl p-6 sm:p-7 shadow-2xl relative flex flex-col items-center text-center animate-in zoom-in-95 duration-150 border border-neutral-800">
        {/* Top Close Button */}
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          className="absolute top-4 right-4 p-1.5 rounded-xl text-neutral-400 hover:text-white hover:bg-neutral-800 transition-colors cursor-pointer"
        >
          <X className="w-5 h-5" />
        </button>

        <div className="w-11 h-11 rounded-2xl bg-sky-500/15 border border-sky-500/25 text-sky-400 flex items-center justify-center mt-1 mb-3">
          <ShieldCheck className="w-5 h-5" />
        </div>

        {/* Headline */}
        <h2 className="text-xl font-extrabold text-white tracking-tight mb-2">
          Please read and agree
        </h2>

        {/* Terms & Privacy Links and Explanation */}
        <div className="text-xs text-neutral-300 leading-relaxed max-w-xs mb-6 space-y-2">
          <p>
            Review our{' '}
            <button
              type="button"
              onClick={() => onOpenLegalDoc('terms')}
              className="text-sky-400 font-semibold underline underline-offset-2 hover:text-sky-300 transition-colors cursor-pointer"
            >
              Terms of Use
            </button>{' '}
            and{' '}
            <button
              type="button"
              onClick={() => onOpenLegalDoc('privacy')}
              className="text-sky-400 font-semibold underline underline-offset-2 hover:text-sky-300 transition-colors cursor-pointer"
            >
              Privacy Policy
            </button>
            .
          </p>
          <p className="text-neutral-400 font-normal text-xs leading-relaxed">
            By continuing, you confirm you are 18 or older. Your phone number and age stay private, and we never sell your personal data.
          </p>
        </div>

        {/* Primary Action Button */}
        <button
          type="button"
          onClick={onAgree}
          className="w-full h-11 px-6 rounded-xl bg-sky-600 hover:bg-sky-500 active:bg-sky-700 text-white font-bold text-sm shadow-lg shadow-sky-600/20 transition-all active:scale-[0.99] cursor-pointer"
        >
          Agree and continue
        </button>
      </div>
    </div>
  );
};

