/** @odoo-module */
import { Component } from "@odoo/owl";

    export class OrderSummaryReceipt extends Component {

         static template = 'OrderSummaryReceipt';
         static props = {
            data:{ type: Object },
        }
         setup() {
            super.setup();
        }
    }
