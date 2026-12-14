/** @odoo-module */
import { Component } from "@odoo/owl";

    export class PaymentSummaryReceipt extends Component {

         static template = 'PaymentSummaryReceipt';
         static props = {
            data:{ type: Object },
        }
         setup() {
            super.setup();
         }

    }
