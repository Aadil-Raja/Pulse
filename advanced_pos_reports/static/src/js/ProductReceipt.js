/** @odoo-module */
import { Component } from "@odoo/owl";

    export class ProductSummaryReceipt extends Component {

         static template = 'ProductSummaryReceipt';
         static props = {
            data:{ type: Object },
        }
         setup() {
            super.setup();
         }

    }
